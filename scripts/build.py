#!/usr/bin/env python3
"""Merge the raw scrapes in data/raw/ into data/films.json, the one file the site reads.

    python3 scripts/build.py

Inputs
  data/raw/imdb.json        {history: [...], ratings: [...]}      (from IMDb watch history + ratings)
  data/raw/letterboxd.json  {lists, userFilms, details, imdbToSlug} (from Letterboxd)
  kinoman.config.json       list titles / urls / which IMDb title types count as films
"""
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"


def load(p, default=None):
    try:
        return json.loads(Path(p).read_text())
    except FileNotFoundError:
        if default is not None:
            return default
        raise


def clean_lang(s):
    s = s.replace("\xa0", " ")
    s = re.sub(r"\s*\(.*?\)\s*", "", s).strip()
    return s


GENRE_ALIASES = {"Sci-Fi": "Science Fiction", "Musical": "Music"}


def assign_director_countries(films, imdb, cfg, codes):
    """Country of a film = home country of its director(s), from Wikidata (data/raw/directors.json).

    Production countries stay on the film as prodCountries / prodCountryCodes."""
    wd = load(RAW / "directors.json", {"byImdb": {}, "byName": {}})
    overrides = cfg.get("directorCountries", {})
    topo = load(ROOT / "assets" / "vendor" / "countries-50m.json")
    on_map = {str(g.get("id")) for g in topo["objects"]["countries"]["geometries"] if g.get("id")}
    # numeric code -> display name, preferring Letterboxd's spelling ("USA", "UK")
    names = {}
    defunct = {"USSR", "Soviet Union", "West Germany", "East Germany", "Czechoslovakia", "Yugoslavia", "Serbia and Montenegro"}
    for f in films:
        for c, code in zip(f["countries"], f["countryCodes"]):
            if c not in defunct:
                names.setdefault(code, c)
    name_to_nm = {}
    for h in imdb.get("history", []):
        for p in h.get("directors", []):
            name_to_nm.setdefault(p["name"], p["id"])
    # how often each country shows up in a director's films' production countries (tie-breaker)
    prod_votes = {}
    for f in films:
        for p in f["directors"]:
            v = prod_votes.setdefault(p["name"], {})
            for code in f["countryCodes"]:
                v[code] = v.get(code, 0) + 1

    def norm_code(num):
        return str(int(num)) .zfill(3) if num and str(num).isdigit() else None

    def home(person):
        name = person["name"]
        if name in overrides:
            c = overrides[name]
            return str(codes.get(c, c)), c
        rec = wd["byImdb"].get(person.get("imdb") or name_to_nm.get(name) or "") or wd["byName"].get(name)
        if not rec:
            return None
        birth = rec.get("birth") or {}
        bnum = norm_code(birth.get("num"))
        cands = []
        for c in rec.get("cits", []):
            num = norm_code(c.get("num"))
            if num not in on_map:  # defunct state (Soviet Union, Yugoslavia…): use the birthplace's country
                num = bnum if bnum in on_map else None
            if num and num not in [x[0] for x in cands]:
                cands.append((num, c["name"]))
        if not cands and bnum in on_map:
            cands = [(bnum, birth.get("name"))]
        if not cands:
            return None
        if len(cands) > 1:
            if bnum in [x[0] for x in cands]:
                cands = [x for x in cands if x[0] == bnum]
            else:
                votes = prod_votes.get(name, {})
                cands.sort(key=lambda x: -votes.get(x[0], 0))
        num, wname = cands[0]
        return num, names.get(num, wname)

    lang_countries = load(ROOT / "scripts" / "language_countries.json", {})
    film_overrides = cfg.get("filmCountries", {})
    cache = {}
    for f in films:
        f["prodCountries"], f["prodCountryCodes"] = f["countries"], f["countryCodes"]
        label = dict(zip(f["prodCountryCodes"], f["prodCountries"]))
        D = []
        for p in f["directors"]:
            if p["name"] not in cache:
                cache[p["name"]] = home(p)
            h = cache[p["name"]]
            p["country"] = h[1] if h else None
            if h and h[0] not in D:
                D.append(h[0]); label.setdefault(h[0], h[1])
        P = list(f["prodCountryCodes"])
        lang = f["languages"][0] if f["languages"] else None
        L = set(lang_countries.get(lang, [])) if lang else set()

        # Mete's rule: language ∩ director ∩ production; else a pair (language first); else director
        def inter(xs, *sets):
            return [x for x in xs if all(x in s_ for s_ in sets)]
        steps = [
            ("language, director and production", lambda: inter(D, L, set(P)) if L else []),
            ("language and production", lambda: inter(P, L) if L else []),
            ("language and director", lambda: inter(D, L) if L else []),
            ("director and production", lambda: inter(D, set(P))),
            ("director", lambda: D),
            ("production", lambda: P[:1]),
        ]
        chosen, rule = [], None
        key = f.get("lb") or f.get("imdb")
        if key in film_overrides or f["title"] in film_overrides:
            c = film_overrides.get(key) or film_overrides[f["title"]]
            chosen, rule = [str(codes.get(c, c))], "set by hand"
            label.setdefault(chosen[0], c)
        else:
            for rule, fn in steps:
                chosen = fn()
                if chosen:
                    break
        f["countryCodes"] = chosen
        f["countries"] = [names.get(c) if label.get(c) in defunct else label.get(c) or names.get(c, c) for c in chosen]
        f["countryRule"] = rule
    missing = sorted(n for n, h in cache.items() if not h)
    if missing:
        print(f"{len(missing)} directors with no known country (add them to directorCountries in kinoman.config.json):",
              ", ".join(missing), file=sys.stderr)


def main():
    cfg = load(ROOT / "kinoman.config.json")
    imdb = load(RAW / "imdb.json", {"history": [], "ratings": []})
    lb = load(RAW / "letterboxd.json", {"lists": {}, "userFilms": [], "details": {}, "imdbToSlug": {}})
    codes = load(ROOT / "scripts" / "country_codes.json")
    include = set(cfg.get("includeTypes", ["movie", "tvMovie", "short"]))

    details = lb.get("details", {})
    by_imdb_slug = {d["imdb"]: s for s, d in details.items() if d.get("imdb")}
    by_imdb_slug.update({k: v for k, v in lb.get("imdbToSlug", {}).items() if v})
    hist = {h["imdb"]: h for h in imdb.get("history", [])}
    my_imdb = {r["imdb"]: r for r in imdb.get("ratings", []) if r.get("rating")}
    user_films = {u["slug"]: u for u in lb.get("userFilms", [])}

    lists_meta = {k: {"title": v["title"], "url": v.get("short") or v["url"], "source": v["source"]} for k, v in cfg["lists"].items()}
    lists_meta["imdb"] = {"title": "IMDb watch history", "url": "https://www.imdb.com" + cfg["imdbUserPath"] + "watchhistory/", "source": "imdb"}
    lists_meta["letterboxd"] = {"title": "Letterboxd diary", "url": f"https://letterboxd.com/{cfg['letterboxdUser']}/films/", "source": "letterboxd"}

    list_entries = {}  # slug -> {listKey: (rank, rating)}
    for key, entries in lb.get("lists", {}).items():
        for e in entries:
            list_entries.setdefault(e["slug"], {})[key] = e

    # watch order comes from Letterboxd only (IMDb's order moves when a film is re-rated):
    # the films page lists films newest-added first; dated diary entries give the actual date
    lb_order = {u["slug"]: i for i, u in enumerate(lb.get("userFilms", []))}
    watched = {}
    for e in lb.get("diary", []):
        if e.get("date") and e["date"] > watched.get(e["slug"], ""):
            watched[e["slug"]] = e["date"]

    films = {}

    def get_film(key):
        return films.setdefault(key, {"lists": [], "ranks": {}})

    # 1. every Letterboxd film (lists + diary)
    slugs = set(list_entries) | set(user_films)
    for slug in slugs:
        d = details.get(slug)
        if not d:
            continue
        f = get_film(slug)
        f["lb"] = slug
        if d.get("imdb"):
            f["imdb"] = d["imdb"]
        if slug in user_films:
            f["lists"].append("letterboxd")
            if user_films[slug].get("rating"):
                f["myLb"] = user_films[slug]["rating"]
        for key, e in list_entries.get(slug, {}).items():
            f["lists"].append(key)
            f["ranks"][key] = e["rank"]
            if e.get("rating") and not f.get("myLb"):
                f["myLb"] = e["rating"]

    # 2. IMDb history titles (films only), joined by IMDb id
    imdb_to_key = {f["imdb"]: k for k, f in films.items() if f.get("imdb")}
    for iid, h in hist.items():
        if h.get("type") not in include:
            continue
        key = imdb_to_key.get(iid) or by_imdb_slug.get(iid) or iid
        f = get_film(key)
        f["imdb"] = iid
        if key in details:
            f["lb"] = key
        f["lists"].append("imdb")
        imdb_to_key[iid] = key

    # 3. fill fields
    out = []
    for key, f in films.items():
        d = details.get(f.get("lb") or "", {})
        h = hist.get(f.get("imdb") or "", {})
        if not d and not h:
            continue
        r = my_imdb.get(f.get("imdb") or "")
        genres = d.get("genres") or [GENRE_ALIASES.get(g, g) for g in h.get("genres", [])]
        genres = [g for g in genres if g != "TV Movie"]
        countries = d.get("countries", [])
        langs = []
        for l in d.get("languages", []):
            l = clean_lang(l)
            if l and l not in langs:
                langs.append(l)
        # attach IMDb person ids where names match
        imdb_people = {p["name"]: p["id"] for p in h.get("directors", []) + h.get("stars", [])}
        def people(lst, fallback):
            if lst:
                return [{"name": p["name"], "lb": p.get("lb") or None, "imdb": imdb_people.get(p["name"])} for p in lst]
            return [{"name": p["name"], "lb": None, "imdb": p["id"]} for p in fallback]
        film = {
            "id": key,
            "title": d.get("title") or h.get("title"),
            "orig": d.get("orig") or (h.get("orig") if h.get("orig") != h.get("title") else None),
            "year": d.get("year") or h.get("year"),
            "runtime": d.get("runtime") or h.get("runtime"),
            "genres": genres,
            "countries": countries,
            "countryCodes": [str(codes.get(c, c)) for c in countries],
            "languages": langs,
            "directors": people(d.get("directors"), h.get("directors", [])),
            "cast": people(d.get("cast", [])[:10], h.get("stars", [])),
            "synopsis": d.get("synopsis") or h.get("plot"),
            "tagline": d.get("tagline"),
            "themes": d.get("themes", [])[:4],
            "poster": d.get("poster"),
            "posterImdb": h.get("poster"),
            "recent": lb_order.get(f.get("lb"), 9999),
            "watched": watched.get(f.get("lb")),
            "imdb": f.get("imdb"),
            "lb": f.get("lb"),
            "tmdb": d.get("tmdb"),
            "imdbAvg": h.get("imdbAvg"),
            "imdbVotes": h.get("imdbVotes"),
            "lbAvg": d.get("lbAvg"),
            "lbCount": d.get("lbCount"),
            "myImdb": r["rating"] if r else None,
            "myLb": f.get("myLb"),  # 1–10, i.e. half-stars
            "lists": sorted(set(f["lists"])),
            "ranks": f["ranks"],
        }
        out.append(film)

    assign_director_countries(out, imdb, cfg, codes)
    out.sort(key=lambda x: (-(x["year"] or 0), x["title"] or ""))
    data = {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "lists": lists_meta,
        "films": out,
    }
    (ROOT / "data" / "films.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    unmapped = sorted({c for f in out for c, code in zip(f["countries"], f["countryCodes"]) if not code.isdigit() and c != "Kosovo"})
    print(f"films.json: {len(out)} films", file=sys.stderr)
    if unmapped:
        print("countries with no map code (add to scripts/country_codes.json):", unmapped, file=sys.stderr)


if __name__ == "__main__":
    main()
