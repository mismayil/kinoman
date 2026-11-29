// kinoman scraper — functions that run INSIDE a browser page (letterboxd.com or imdb.com).
// They are injected by scripts/refresh.py (Playwright) but you can also paste this file into
// the devtools console of the right site and call the function by hand.
//
// Each function returns plain JSON-able data; scripts/build.py merges it into data/films.json.

(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function getText(url, tries = 4) {
    let last = '';
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(url, { credentials: 'omit' });
        if (r.status === 404) return null;
        if (r.ok) return { url: r.url, text: await r.text() };
        last = 'HTTP ' + r.status;
      } catch (e) { last = String(e); }
      await sleep(800 * (i + 1));
    }
    console.log('[kinoman] gave up on', url, last);
    return null;
  }
  // say why a page that should have entries came back without them
  function explainEmpty(url, res) {
    if (!res) return;
    const d = parse(res.text);
    console.log('[kinoman] no entries on', url, '→', res.url, 'title:', JSON.stringify(d.title), 'size:', res.text.length);
  }
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');

  async function pool(items, n, fn, onProgress) {
    let i = 0, done = 0;
    const out = new Array(items.length);
    async function worker() {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
        done++;
        if (onProgress && done % 25 === 0) onProgress(done, items.length);
      }
    }
    await Promise.all(Array.from({ length: n }, worker));
    return out;
  }

  // ---------------------------------------------------------------- Letterboxd
  async function lbList(path) {
    const out = [];
    for (let p = 1; p < 100; p++) {
      const res = await getText(path + (p > 1 ? `page/${p}/` : ''));
      if (!res) break;
      const d = parse(res.text);
      const items = [...d.querySelectorAll('li.posteritem')];
      if (!items.length) break;
      for (const li of items) {
        const c = li.querySelector('[data-item-slug]');
        out.push({ slug: c.dataset.itemSlug, rating: li.dataset.ownerRating ? +li.dataset.ownerRating : null });
      }
      if (!d.querySelector(`a[href*="/page/${p + 1}/"]`)) break;
    }
    return out.map((x, i) => ({ ...x, rank: i + 1 }));
  }

  async function lbUserFilms(user) {
    const out = [];
    for (let p = 1; p < 200; p++) {
      const res = await getText(`/${user}/films/` + (p > 1 ? `page/${p}/` : ''));
      if (!res) break;
      const d = parse(res.text);
      const items = [...d.querySelectorAll('li.griditem')];
      if (!items.length) { if (p === 1 || out.length % 72 === 0) explainEmpty(`films page ${p}`, res); break; }
      for (const li of items) {
        const c = li.querySelector('[data-item-slug]');
        const m = (li.querySelector('.rating')?.className || '').match(/rated-(\d+)/);
        out.push({ slug: c.dataset.itemSlug, rating: m ? +m[1] : null });
      }
      // page 1 is served without pagination links, so keep going until a page comes back empty
    }
    return out;
  }

  // Dated diary entries (only films logged with a date), newest first
  async function lbDiary(user) {
    const out = [];
    for (let p = 1; p < 200; p++) {
      const res = await getText(`/${user}/films/diary/` + (p > 1 ? `page/${p}/` : ''));
      if (!res) break;
      const rows = [...parse(res.text).querySelectorAll('tr.diary-entry-row')];
      if (!rows.length) { if (p === 1) explainEmpty('diary page 1', res); break; }
      for (const tr of rows) {
        const m = (tr.querySelector('a.daydate')?.getAttribute('href') || '').match(/for\/(\d{4})\/(\d{2})\/(\d{2})/);
        const slug = tr.querySelector('[data-item-slug]')?.dataset.itemSlug;
        if (slug && m) out.push({ slug, date: `${m[1]}-${m[2]}-${m[3]}` });
      }
    }
    return out;
  }

  function lbFilmDetails(res) {
    const d = parse(res.text);
    let ld = {};
    try {
      ld = JSON.parse(d.querySelector('script[type="application/ld+json"]').textContent.replace(/\/\*[\s\S]*?\*\//g, ''));
    } catch (e) {}
    const links = (p) => [...new Map([...d.querySelectorAll(`a[href*="${p}"]`)]
      .map((a) => [a.getAttribute('href'), a.textContent.trim()])).values()];
    const person = (x) => ({ name: x.name, lb: (x.sameAs || '').replace(/^https:\/\/letterboxd\.com\//, '').replace(/\/$/, '') });
    const imdbHref = d.querySelector('a[data-track-action="IMDb"]')?.getAttribute('href') || '';
    const slug = (res.url.match(/\/film\/([^/]+)\//) || [])[1];
    const year = +(d.querySelector('.releasedate a, span.releasedate a, .releaseyear a')?.textContent || 0) || null;
    const dur = (d.querySelector('p.text-footer')?.textContent || '').match(/(\d+)\s*mins/);
    return {
      slug,
      title: ld.name || d.querySelector('h1')?.textContent?.trim(),
      orig: d.querySelector('.originalname')?.textContent?.trim() || null,
      year,
      imdb: (imdbHref.match(/tt\d+/) || [])[0] || null,
      tmdb: d.body.dataset.tmdbId || null,
      runtime: dur ? +dur[1] : null,
      directors: (ld.director || []).map(person),
      cast: (ld.actor || []).slice(0, 12).map(person),
      genres: links('/films/genre/'),
      countries: (ld.countryOfOrigin || []).map((c) => c.name),
      languages: links('/films/language/'),
      themes: links('/films/theme/').slice(0, 6),
      synopsis: ld.description || null,
      tagline: d.querySelector('.tagline')?.textContent?.trim() || null,
      poster: ld.image || null,
      backdrop: d.querySelector('meta[property="og:image"]')?.content || null,
      lbAvg: ld.aggregateRating?.ratingValue ?? null,
      lbCount: ld.aggregateRating?.ratingCount ?? null,
    };
  }

  // Run on letterboxd.com. `known` = {slug: details} from the previous build, skipped unless force.
  window.kinomanLetterboxd = async function ({ user, lists, imdbIds = [], known = {}, knownImdb = {}, force = false, concurrency = 6 }) {
    const log = (...a) => console.log('[kinoman]', ...a);
    const out = { lists: {}, userFilms: [], diary: [], details: {}, imdbToSlug: {} };
    for (const [key, path] of Object.entries(lists)) {
      out.lists[key] = await lbList(path);
      log('list', key, out.lists[key].length);
    }
    out.userFilms = await lbUserFilms(user);
    out.diary = await lbDiary(user);
    log('diary entries', out.diary.length);
    log('user films', out.userFilms.length);

    const slugs = new Set([...Object.values(out.lists).flat().map((x) => x.slug), ...out.userFilms.map((x) => x.slug)]);
    const todo = [...slugs].filter((s) => force || !known[s]);
    log('film pages to fetch', todo.length, 'of', slugs.size);
    await pool(todo, concurrency, async (s) => {
      const res = await getText(`/film/${s}/`);
      if (res) out.details[s] = lbFilmDetails(res);
    }, (a, b) => log('films', a, '/', b));

    const seenImdb = new Set();
    for (const s of slugs) { const det = out.details[s] || known[s]; if (det?.imdb) seenImdb.add(det.imdb); }
    const missing = imdbIds.filter((id) => !seenImdb.has(id) && (force || !knownImdb[id]));
    log('imdb-only titles to resolve', missing.length);
    await pool(missing, concurrency, async (id) => {
      const res = await getText(`/imdb/${id}/`);
      if (res && /\/film\//.test(res.url)) {
        const det = lbFilmDetails(res);
        if (!det.imdb) det.imdb = id;
        out.details[det.slug] = det;
        out.imdbToSlug[id] = det.slug;
      } else out.imdbToSlug[id] = null;
    }, (a, b) => log('imdb→lb', a, '/', b));
    return out;
  };

  // ---------------------------------------------------------------- IMDb
  function imdbConv(e) {
    const t = e.node.title;
    const cr = t.principalCreditsV2 || [];
    const g = (n) => (cr.find((c) => c.grouping.text.startsWith(n))?.credits || []).map((c) => ({ id: c.name.id, name: c.name.nameText.text }));
    return {
      imdb: t.id, title: t.titleText?.text, orig: t.originalTitleText?.text, type: t.titleType?.id,
      year: t.releaseYear?.year ?? null, genres: (t.titleGenres?.genres || []).map((x) => x.genre.text),
      imdbAvg: t.ratingsSummary?.aggregateRating ?? null, imdbVotes: t.ratingsSummary?.voteCount ?? null,
      runtime: t.runtime ? Math.round(t.runtime.seconds / 60) : null, plot: t.plot?.plotText?.plainText || null,
      poster: t.primaryImage?.url || null, directors: g('Director'), stars: g('Star'),
    };
  }

  // Parse the __NEXT_DATA__ JSON of an IMDb list/watch-history page.
  window.kinomanImdbParse = function (text) {
    const pp = JSON.parse(text).props.pageProps;
    const ats = pp.mainColumnData && pp.mainColumnData.advancedTitleSearch;
    return { total: pp.totalItems ?? ats?.total ?? null, items: (ats?.edges || []).map(imdbConv) };
  };

  // Run on imdb.com. Reads the public watch history via the server-rendered page data.
  window.kinomanImdbHistory = async function ({ userPath }) {
    const all = [];
    for (let p = 1; p <= 40; p++) {
      const res = await getText(`${userPath}watchhistory/?page=${p}`);
      if (!res) break;
      const m = res.text.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!m) break;
      const ed = JSON.parse(m[1]).props.pageProps.mainColumnData.advancedTitleSearch.edges;
      if (!ed.length) break;
      all.push(...ed.map(imdbConv));
      if (ed.length < 250) break;
    }
    return all;
  };

  // Run on an imdb.com /user/<id>/ratings/?page=N page AFTER it has rendered: the owner's
  // ratings are filled in client-side, so they are read from the DOM.
  window.kinomanImdbRatingsFromDom = function () {
    return [...document.querySelectorAll('li.ipc-metadata-list-summary-item')].map((li) => {
      const id = (li.querySelector('a[href*="/title/tt"]')?.href.match(/tt\d+/) || [])[0];
      const r = li.querySelector('[data-testid="ratingGroup--other-user-rating"]')?.innerText;
      const when = (li.innerText.match(/Rated on ([A-Z][a-z]{2} \d{1,2}, \d{4})/) || [])[1] || null;
      return { imdb: id, rating: r ? +r : null, ratedOn: when };
    }).filter((x) => x.imdb);
  };
})();
