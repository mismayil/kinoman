#!/usr/bin/env python3
"""Re-scrape Letterboxd + IMDb with a headless browser and rebuild data/films.json.

    pip install playwright && python -m playwright install chromium
    python3 scripts/refresh.py            # incremental: only new films get their pages fetched
    python3 scripts/refresh.py --force    # refetch every Letterboxd film page

Runs the same in-page functions as scripts/scrape.js. A real (headless) browser is used
because IMDb fills in your own ratings client-side, and both sites are friendlier to a
browser than to a bare HTTP client.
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
    ids = {p["id"] for h in history for p in h.get("directors", [])}
    known_names = {p["name"] for h in history for p in h.get("directors", [])}
    names = {p["name"] for d in lb_details.values() for p in d.get("directors", [])} - known_names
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


def main():
    force = "--force" in sys.argv
    cfg = json.loads((ROOT / "kinoman.config.json").read_text())
    js = (ROOT / "scripts" / "scrape.js").read_text()
    prev_imdb = load(RAW / "imdb.json", {"history": [], "ratings": []})
    prev_lb = load(RAW / "letterboxd.json", {"details": {}, "imdbToSlug": {}})
    include = set(cfg.get("includeTypes", ["movie"]))
    user_path = cfg["imdbUserPath"]

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(user_agent=UA, locale="en-US", viewport={"width": 1280, "height": 900})
        page = ctx.new_page()
        page.on("console", lambda m: m.text.startswith("[kinoman]") and log(m.text))

        # ---- IMDb watch history (server-rendered data)
        page.goto(f"https://www.imdb.com{user_path}watchhistory/", wait_until="domcontentloaded", timeout=60000)
        page.evaluate(js)
        history = page.evaluate("(a) => window.kinomanImdbHistory(a)", {"userPath": user_path})
        log("imdb history", len(history))

        # ---- IMDb ratings (rendered client-side, so read from the DOM page by page)
        ratings = []
        for n in range(1, 60):
            page.goto(f"https://www.imdb.com{user_path}ratings/?page={n}", wait_until="domcontentloaded", timeout=60000)
            try:
                page.wait_for_selector("li.ipc-metadata-list-summary-item", timeout=30000)
                page.wait_for_selector('[data-testid="ratingGroup--other-user-rating"]', timeout=20000)
            except Exception:
                break
            page.wait_for_timeout(1500)
            page.evaluate(js)
            rows = page.evaluate("() => window.kinomanImdbRatingsFromDom()")
            ratings += rows
            log("imdb ratings page", n, len(rows))
            if len(rows) < 250:
                break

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

    if not history or shrunk(history, prev_imdb.get("history", [])):
        sys.exit(f"IMDb watch history looks wrong ({len(history)} titles); keeping old data.")
    if shrunk(ratings, prev_imdb.get("ratings", [])):
        log(f"IMDb ratings look incomplete ({len(ratings)}); keeping previous ratings.")
        ratings = prev_imdb["ratings"]
    if not lb.get("userFilms") or shrunk(lb["userFilms"], prev_lb.get("userFilms", [])):
        sys.exit(f"Letterboxd diary looks wrong ({len(lb.get('userFilms', []))} films); keeping old data.")

    details = {**({} if force else prev_lb.get("details", {})), **lb["details"]}
    imdb_to_slug = {**({} if force else prev_lb.get("imdbToSlug", {})), **lb["imdbToSlug"]}
    RAW.mkdir(parents=True, exist_ok=True)
    (RAW / "imdb.json").write_text(json.dumps({"history": history, "ratings": ratings}, ensure_ascii=False))
    (RAW / "letterboxd.json").write_text(json.dumps(
        {"lists": lb["lists"], "userFilms": lb["userFilms"], "details": details, "imdbToSlug": imdb_to_slug},
        ensure_ascii=False))
    update_directors(history, details)
    log("letterboxd lists", {k: len(v) for k, v in lb["lists"].items()}, "diary", len(lb["userFilms"]),
        "new film pages", len(lb["details"]))
    subprocess.run([sys.executable, str(ROOT / "scripts" / "build.py")], check=True)


if __name__ == "__main__":
    main()
