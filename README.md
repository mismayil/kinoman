# KINOMAN

A personal atlas of the films I have watched: a static site for GitHub Pages, built from my
Letterboxd lists and diary and my IMDb watch history and ratings.

- **Filters** (top): my lists, genre, language, country, from / before year, free-text search.
  Every panel, the map and the stats follow them. Filters are kept in the URL, so a filtered view can be shared.
- **World map**: countries shaded by how many films I watched from them. Click the map, then zoom:
  posters appear on each country. Click a country for its list.
- **Index panels**: directors, actors, genres, countries, languages, decades, my lists. Each has
  its own search and sort (most watched, my rating, A–Z). Directors and actors open a profile;
  the others filter the page.
- **Film and person cards**: my IMDb rating and my Letterboxd rating next to the public averages,
  plus synopsis, cast, countries, languages and links out.

## Preview locally

```sh
cd ~/Desktop/kinoman
python3 -m http.server 8000
# open http://localhost:8000
```

Opening `index.html` straight from disk will not work: browsers block `fetch` of local files.

## Publish on GitHub Pages

1. Create a repository (for example `kinoman`) and push this folder to it.
2. Settings → Pages → Build and deployment → *Deploy from a branch* → `main` / `(root)`.
3. The site appears at `https://<your-username>.github.io/kinoman/`. All paths are relative, so it
   works under that sub-path (or at the root of a `<your-username>.github.io` repository).
4. Settings → Actions → General → Workflow permissions → *Read and write permissions*, so the
   refresh workflow can commit the new data.

## How the data gets refreshed

A static site cannot read Letterboxd or IMDb from the browser (no public API, and cross-origin
requests are blocked). So the data is scraped *outside* the page and saved as `data/films.json`:

| piece | what it does |
| --- | --- |
| `scripts/scrape.js` | functions that run inside a real browser on letterboxd.com / imdb.com |
| `scripts/refresh.py` | reads Letterboxd with a headless Chromium (Playwright), merges your IMDb CSV exports from `data/imdb/`, saves `data/raw/*.json`, then calls `build.py` |
| `scripts/build.py` | merges the raw files into `data/films.json` (what the site reads) |
| `.github/workflows/refresh.yml` | runs `refresh.py` on GitHub and commits the result when you start it |

Only films that are new since the last run get their Letterboxd page fetched, so a refresh takes a
minute or two. `python3 scripts/refresh.py --force` refetches everything.

**To refresh:** on GitHub, open the repository's **Actions** tab → *Refresh film data* →
**Run workflow**. When it finishes it commits the new `data/films.json`, and Pages republishes the
site a minute later. To make it automatic, uncomment the `schedule` lines in
`.github/workflows/refresh.yml`.

**IMDb data.** IMDb asks visitors to prove they are human, so it is not scraped. Instead, use
IMDb's own export:

1. On imdb.com, open *Your ratings* → the ⋯ menu → **Export** (or *Your activity → Exports*).
   IMDb prepares a CSV and lets you download it from the Exports page.
2. Save it as `data/imdb/ratings.csv` (any `.csv` name in that folder works; a watch-history or
   list export can sit next to it).
3. Commit and push, then run *Refresh film data*. Your IMDb ratings, and any newly rated films,
   are merged in; films already on the site keep their details.

Without a new export, the refresh keeps the IMDb data it already has and still updates
everything from Letterboxd.

## Configuration

`kinoman.config.json` holds the Letterboxd username, the IMDb profile path, and the lists shown
under *My taste*. Add another Letterboxd list there and it becomes a filter on the next refresh.

## Data notes

- Ratings: IMDb is out of 10. Letterboxd is stored as half-stars (1–10) and shown out of 5.
  "My average" uses my IMDb rating where there is one, otherwise my Letterboxd rating.
- A film's country combines three signals: countries where its original language is official
  (CLDR), its director's home country (Wikidata citizenship, birth country breaking ties) and its
  production countries. The first non-empty of these wins: all three agree → language +
  production → language + director → director + production → director → first production
  country. Each film card says which rule matched. Fix a director with `directorCountries` in
  `kinoman.config.json` (e.g. `"Roman Polanski": "Poland"`), or a single film with
  `filmCountries` (e.g. `"hamnet": "UK"`, keyed by Letterboxd slug or title). Language is the
  film's original language.
- TV series in the IMDb history are left out; change `includeTypes` in the config to include them.
- Map outlines: Natural Earth, via [world-atlas](https://github.com/topojson/world-atlas). Map: Leaflet.
