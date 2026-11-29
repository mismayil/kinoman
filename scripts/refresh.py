#!/usr/bin/env python3
"""Re-scrape Letterboxd, read IMDb exports, and rebuild data/films.json.

    pip install playwright && python -m playwright install chromium
    python3 scripts/refresh.py            # incremental: only new films get their pages fetched
    python3 scripts/refresh.py --force    # refetch every Letterboxd film page

Letterboxd is read with the in-page functions in scripts/scrape.js (headless browser).
IMDb is not scraped (it asks visitors to prove they are human); instead put IMDb's own CSV
exports in data/imdb/ (see README).
"""
import json
import subprocess
import urllib.parse
import urllib.request
import sys
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")


def log(*a):
    print("[refresh]", *a, flush=True)


def load(p, default):
    try:
        return json.loads(Path(p).read_text())
    except FileNotFoundError:
        return default


SPARQL_BODY = """
 OPTIONAL { ?p wdt:P27 ?cit . ?cit rdfs:label ?citName FILTER(lang(?citName)='en') OPTIONAL { ?cit wdt:P299 ?citNum } }
 OPTIONAL { ?p wdt:P19 ?bp . ?bp wdt:P17 ?bc . ?bc wdt:P299 ?bcNum . ?bc rdfs:label ?bcName FILTER(lang(?bcName)='en') }
 BIND(EXISTS { ?p wdt:P106 wd:Q2526255 } AS ?dir)"""


def sparql(query):
    req = urllib.request.Request(
        "https://query.wikidata.org/sparql",
        data=urllib.parse.urlencode({"query": query}).encode(),
        headers={"Accept": "application/sparql-results+json", "User-Agent": "kinoman-refresh/1.0 (personal film site)"},
    )
    with urllib.request.urlopen(req, timeout=90) as r:
        rows = json.load(r)["results"]["bindings"]
    return [{k: v["value"].replace("http://www.wikidata.org/entity/", "") for k, v in b.items()} for b in rows]


def agg(rows):
    people = {}
    for r in rows:
        p = people.setdefault(r["key"], {}).setdefault(r["p"], {"qid": r["p"], "director": r.get("dir") == "true", "cits": [], "birth": None})
        if r.get("citName"):
            c = {"name": r["citName"], "num": r.get("citNum")}
            if c not in p["cits"]:
                p["cits"].append(c)
        if r.get("bcNum"):
            p["birth"] = {"name": r["bcName"], "num": r["bcNum"]}
    return {k: sorted(v.values(), key=lambda p: (not p["director"], not p["cits"]))[0] for k, v in people.items()}


def update_directors(history, lb_details):
    """Look up where new directors are from (Wikidata), keyed by IMDb person id, else by name."""
    path = RAW / "directors.json"
    wd = load(path, {"byImdb": {}, "byName": {}})
    ids = {p["id"] for h in history for p in h.get("directors", []) if p.get("id")}
    known_names = {p["name"] for h in history for p in h.get("directors", []) if p.get("id")}
    names = ({p["name"] for d in lb_details.values() for p in d.get("directors", [])}
             | {p["name"] for h in history for p in h.get("directors", []) if not p.get("id")}) - known_names
    new_ids = sorted(ids - set(wd["byImdb"]))
    new_names = sorted(names - set(wd["byName"]))
    try:
        for i in range(0, len(new_ids), 150):
            vals = " ".join(f'"{x}"' for x in new_ids[i:i + 150])
            wd["byImdb"].update(agg(sparql(f"SELECT * WHERE {{ VALUES ?key {{ {vals} }} ?p wdt:P345 ?key . {SPARQL_BODY} }}")))
        for i in range(0, len(new_names), 60):
            vals = " ".join(json.dumps(n, ensure_ascii=False) + "@en" for n in new_names[i:i + 60])
            wd["byName"].update(agg(sparql(f"SELECT * WHERE {{ VALUES ?key {{ {vals} }} ?p rdfs:label ?key ; wdt:P31 wd:Q5 . {SPARQL_BODY} }}")))
    except Exception as e:  # not fatal: those films fall back to production country
        log("wikidata lookup failed:", e)
    path.write_text(json.dumps(wd, ensure_ascii=False))
    log("directors looked up", len(new_ids), "by id,", len(new_names), "by name")


TYPE_MAP = {"movie": "movie", "tv movie": "tvMovie", "short": "short", "video": "video", "tv series": "tvSeries",
            "tv mini series": "tvMiniSeries", "tv episode": "tvEpisode", "tv special": "tvSpecial", "video game": "videoGame",
            "tv short": "tvShort", "podcast series": "podcastSeries", "music video": "musicVideo"}


def import_imdb_exports(prev):
    """Read IMDb's own CSV exports from data/imdb/*.csv (ratings export and/or list / watch-history exports).

    Titles already known keep their richer details (plot, poster, cast); new titles are added from
    the CSV, and ratings come from the "Your Rating" column. With no CSV files, the previous data stays."""
    import csv
    files = sorted((ROOT / "data" / "imdb").glob("*.csv"))
    if not files:
        log("no IMDb exports in data/imdb/; keeping the previous IMDb data")
        return prev.get("history", []), prev.get("ratings", [])
    by_id = {h["imdb"]: h for h in prev.get("history", [])}
    ratings = {r["imdb"]: r for r in prev.get("ratings", [])}
    rows = []
    for f in files:
        with open(f, newline="", encoding="utf-8-sig") as fh:
            got = [r for r in csv.DictReader(fh) if (r.get("Const") or "").startswith("tt")]
        log("imdb export", f.name, len(got), "titles")
        rows += got

    def num(x, cast=float):
        try:
            return cast(x)
        except (TypeError, ValueError):
            return None

    seen, order = set(), []
    # newest first, like the watch history: by date rated / added
    rows.sort(key=lambda r: r.get("Date Rated") or r.get("Created") or "", reverse=True)
    for r in rows:
        iid = r["Const"]
        if r.get("Your Rating"):
            ratings[iid] = {"imdb": iid, "rating": num(r["Your Rating"], int), "ratedOn": r.get("Date Rated") or None}
        if iid in seen:
            continue
        seen.add(iid)
        h = by_id.get(iid) or {
            "imdb": iid, "title": r.get("Title"), "orig": r.get("Original Title") or r.get("Title"),
            "type": TYPE_MAP.get((r.get("Title Type") or "").strip().lower(), "movie"),
            "year": num(r.get("Year"), int), "genres": [g.strip() for g in (r.get("Genres") or "").split(",") if g.strip()],
            "runtime": num(r.get("Runtime (mins)"), int), "plot": None, "poster": None, "stars": [],
            "directors": [{"id": None, "name": n.strip()} for n in (r.get("Directors") or "").split(",") if n.strip()],
        }
        h["imdbAvg"] = num(r.get("IMDb Rating")) or h.get("imdbAvg")
        h["imdbVotes"] = num(r.get("Num Votes"), int) or h.get("imdbVotes")
        order.append(h)
    # titles that were in the old history but are missing from these exports stay, after the rest
    history = order + [h for h in prev.get("history", []) if h["imdb"] not in seen]
    log("imdb titles", len(history), "ratings", len(ratings))
    return history, list(ratings.values())


def main():
    force = "--force" in sys.argv
    cfg = json.loads((ROOT / "kinoman.config.json").read_text())
    js = (ROOT / "scripts" / "scrape.js").read_text()
    prev_imdb = load(RAW / "imdb.json", {"history": [], "ratings": []})
    prev_lb = load(RAW / "letterboxd.json", {"details": {}, "imdbToSlug": {}})
    include = set(cfg.get("includeTypes", ["movie"]))
    user_path = cfg["imdbUserPath"]

    # IMDb asks visitors to confirm they are human, so it is not scraped. Its own CSV exports
    # (dropped into data/imdb/) are read instead; without new exports the previous data is kept.
    history, ratings = import_imdb_exports(prev_imdb)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(user_agent=UA, locale="en-US", viewport={"width": 1280, "height": 900})
        page = ctx.new_page()
        page.on("console", lambda m: m.text.startswith("[kinoman]") and log(m.text))

        # ---- Letterboxd lists, diary and film pages
        page.goto(f"https://letterboxd.com/{cfg['letterboxdUser']}/", wait_until="domcontentloaded", timeout=60000)
        page.evaluate(js)
        lists = {k: urlparse(v["url"]).path for k, v in cfg["lists"].items() if v["source"] == "letterboxd"}
        imdb_ids = [h["imdb"] for h in history if h.get("type") in include]
        lb = page.evaluate(
            "(a) => window.kinomanLetterboxd(a)",
            {
                "user": cfg["letterboxdUser"], "lists": lists, "imdbIds": imdb_ids,
                "known": {} if force else prev_lb.get("details", {}),
                "knownImdb": {} if force else prev_lb.get("imdbToSlug", {}),
                "force": force,
            },
        )
        browser.close()

    # ---- sanity checks: never replace good data with a blocked/empty scrape
    def shrunk(new, old):
        return old and len(new) < 0.6 * len(old)

    if not lb.get("userFilms") or shrunk(lb["userFilms"], prev_lb.get("userFilms", [])):
        print(f"::warning::Letterboxd films page looks incomplete ({len(lb.get('userFilms', []))} films); "
              "keeping the previous list of watched films (lists and ratings in lists still update).")
        lb["userFilms"] = prev_lb.get("userFilms", [])
    if not lb.get("diary") and prev_lb.get("diary"):
        print("::warning::Letterboxd diary came back empty; keeping the previous diary dates.")
        lb["diary"] = prev_lb["diary"]
    for key, entries in lb.get("lists", {}).items():
        if not entries and prev_lb.get("lists", {}).get(key):
            print(f"::warning::Letterboxd list {key} came back empty; keeping the previous version.")
            lb["lists"][key] = prev_lb["lists"][key]

    details = {**({} if force else prev_lb.get("details", {})), **lb["details"]}
    imdb_to_slug = {**({} if force else prev_lb.get("imdbToSlug", {})), **lb["imdbToSlug"]}
    RAW.mkdir(parents=True, exist_ok=True)
    (RAW / "imdb.json").write_text(json.dumps({"history": history, "ratings": ratings}, ensure_ascii=False))
    (RAW / "letterboxd.json").write_text(json.dumps(
        {"lists": lb["lists"], "userFilms": lb["userFilms"], "diary": lb.get("diary", []), "details": details, "imdbToSlug": imdb_to_slug},
        ensure_ascii=False))
    update_directors(history, details)
    log("letterboxd lists", {k: len(v) for k, v in lb["lists"].items()}, "diary", len(lb["userFilms"]),
        "new film pages", len(lb["details"]))
    subprocess.run([sys.executable, str(ROOT / "scripts" / "build.py")], check=True)


if __name__ == "__main__":
    main()
