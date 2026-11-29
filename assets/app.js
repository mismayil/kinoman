/* kinoman — static film history explorer. Reads data/films.json (built by scripts/build.py). */
(() => {
  'use strict';

  // ------------------------------------------------------------------ helpers
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const fmt1 = (x) => (x == null ? '–' : (Math.round(x * 10) / 10).toFixed(1));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const store = {
    get(k, d = null) { try { const v = localStorage.getItem('kinoman:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('kinoman:' + k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem('kinoman:' + k); } catch (e) {} },
  };

  function toast(msg, ms = 4200) {
    const t = $('#toast');
    t.innerHTML = msg;
    t.classList.add('is-on');
    clearTimeout(toast._t);
    if (ms) toast._t = setTimeout(() => t.classList.remove('is-on'), ms);
  }

  // my score on a 10 scale: IMDb rating if there is one, else Letterboxd half-stars
  const mine = (f) => f.myImdb ?? f.myLb ?? null;
  const stars = (r10) => {
    if (r10 == null) return '';
    const full = Math.floor(r10 / 2), half = r10 % 2;
    return '★'.repeat(full) + (half ? '½' : '');
  };
  const poster = (f, w = 230) => {
    if (f.poster) return f.poster.replace(/-0-\d+-0-\d+-crop/, `-0-${w}-0-${Math.round(w * 1.5)}-crop`);
    if (f.posterImdb) return f.posterImdb.replace(/\._V1_.*\.jpg$/, `._V1_QL75_UX${w}_.jpg`);
    return '';
  };
  const lbUrl = (f) => (f.lb ? `https://letterboxd.com/film/${f.lb}/` : null);
  const imdbUrl = (f) => (f.imdb ? `https://www.imdb.com/title/${f.imdb}/` : null);
  const personUrl = (p) => ({
    lb: p.lb ? `https://letterboxd.com/${p.lb}/` : null,
    imdb: p.imdb ? `https://www.imdb.com/name/${p.imdb}/` : null,
  });
  const decade = (y) => (y ? `${Math.floor(y / 10) * 10}s` : null);

  // ------------------------------------------------------------------ state
  let DATA = null;
  let FILMS = [];
  const state = { list: '', genre: '', language: '', country: '', from: '', to: '', q: '', decade: '', person: null };
  let filtered = [];

  // "letterboxd" and "imdb" are where films come from, not lists of taste: keep them out of the taste filter
  const SOURCE_LISTS = new Set(['letterboxd', 'imdb']);
  const tasteLists = (f) => f.lists.filter((k) => !SOURCE_LISTS.has(k));

  // facet definitions: how to read values from a film
  const FACETS = {
    directors: { title: 'Directors', values: (f) => f.directors.map((p) => p.name), person: 'directors', limit: 16 },
    actors: { title: 'Actors', values: (f) => f.cast.slice(0, 8).map((p) => p.name), person: 'cast', limit: 16 },
    genres: { title: 'Genres', values: (f) => f.genres, filter: 'genre', profile: 'Genre', limit: 20 },
    countries: { title: 'Countries', values: (f) => f.countries, filter: 'country', profile: 'Country', limit: 16 },
    languages: { title: 'Languages', values: (f) => (f.languages[0] ? [f.languages[0]] : []), filter: 'language', profile: 'Language', limit: 16 },
    decades: { title: 'Decades', values: (f) => (f.year ? [decade(f.year)] : []), filter: 'decade', profile: 'Decade', limit: 14, defaultSort: 'name-desc' },
    lists: { title: 'My lists', values: (f) => tasteLists(f).map((k) => DATA.lists[k]?.title || k), filter: 'listTitle', profile: 'My list', limit: 10 },
  };

  // ------------------------------------------------------------------ boot
  async function loadData(bust = false) {
    const r = await fetch('data/films.json' + (bust ? `?t=${Date.now()}` : ''), { cache: bust ? 'no-store' : 'default' });
    if (!r.ok) throw new Error('data/films.json: ' + r.status);
    return r.json();
  }

  function setData(d) {
    DATA = d;
    FILMS = d.films.map((f) => ({ ...f, _mine: mine(f), _search: norm([f.title, f.orig, ...f.directors.map((p) => p.name), ...f.cast.map((p) => p.name)].join(' ')) }));
    const when = new Date(d.generated);
    $('#updated').textContent = 'Updated ' + when.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    $('#updated').title = when.toLocaleString();
    const im = d.lists.imdb;
    if (im) $('#src-imdb').href = im.url;
    buildFilterOptions();
  }

  // ------------------------------------------------------------------ filters
  function countValues(films, fn) {
    const m = new Map();
    for (const f of films) for (const v of new Set(fn(f))) m.set(v, (m.get(v) || 0) + 1);
    return m;
  }

  // Dropdown counts follow the other active filters (each dropdown ignores its own selection,
  // so you can still switch to a sibling value). Options with no films are hidden.
  function buildFilterOptions() {
    const opt = (v, label) => `<option value="${esc(v)}">${esc(label)}</option>`;
    const listBase = FILMS.filter((f) => matches(f, 'list'));
    if (SOURCE_LISTS.has(state.list)) state.list = '';
    const order = ['best', 'arthouse'];
    const keys = Object.keys(DATA.lists).filter((k) => !SOURCE_LISTS.has(k)).sort((a, b) => (order.indexOf(a) + 99) % 99 - (order.indexOf(b) + 99) % 99);
    $('#f-list').innerHTML = opt('', `Everything watched (${listBase.length})`) +
      keys.map((k) => [k, listBase.filter((f) => f.lists.includes(k)).length])
        .filter(([k, n]) => n || k === state.list)
        .map(([k, n]) => opt(k, `${DATA.lists[k].title} (${n})`)).join('');
    const fill = (sel, fn, all, key) => {
      const base = FILMS.filter((f) => matches(f, key));
      const m = countValues(base, fn);
      if (state[key] && !m.has(state[key])) m.set(state[key], 0);
      const entries = [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      sel.innerHTML = opt('', `${all} (${base.length})`) + entries.map(([v, n]) => opt(v, `${v} (${n})`)).join('');
    };
    fill($('#f-genre'), FACETS.genres.values, 'All genres', 'genre');
    fill($('#f-language'), FACETS.languages.values, 'All languages', 'language');
    fill($('#f-country'), FACETS.countries.values, 'All countries', 'country');
    syncControls();
  }

  function syncControls() {
    $('#f-list').value = state.list;
    $('#f-genre').value = state.genre;
    $('#f-language').value = state.language;
    $('#f-country').value = state.country;
    $('#f-from').value = state.from;
    $('#f-to').value = state.to;
    if ($('#f-q').value !== state.q) $('#f-q').value = state.q;
  }

  function matches(f, except = null) {
    if (state.list && except !== 'list' && !f.lists.includes(state.list)) return false;
    if (state.genre && except !== 'genre' && !f.genres.includes(state.genre)) return false;
    if (state.language && except !== 'language' && f.languages[0] !== state.language) return false;
    if (state.country && except !== 'country' && !f.countries.includes(state.country)) return false;
    if (state.decade && except !== 'decade' && decade(f.year) !== state.decade) return false;
    const from = parseInt(state.from, 10), to = parseInt(state.to, 10);
    if (from && (!f.year || f.year < from)) return false;
    if (to && (!f.year || f.year >= to)) return false;
    if (state.person) {
      const ps = f[state.person.role] || [];
      if (!ps.some((p) => p.name === state.person.name)) return false;
    }
    if (state.q) {
      const q = norm(state.q);
      if (!q.split(/\s+/).every((t) => f._search.includes(t))) return false;
    }
    return true;
  }

  function chips() {
    const c = [];
    const add = (key, label) => c.push(`<button class="chip" data-clear="${key}" type="button">${esc(label)} <i>×</i></button>`);
    if (state.list) add('list', DATA.lists[state.list]?.title || state.list);
    if (state.genre) add('genre', state.genre);
    if (state.language) add('language', state.language);
    if (state.country) add('country', state.country);
    if (state.decade) add('decade', state.decade);
    if (state.from) add('from', 'From ' + state.from);
    if (state.to) add('to', 'Before ' + state.to);
    if (state.person) add('person', (state.person.role === 'directors' ? 'Directed by ' : 'With ') + state.person.name);
    if (state.q) add('q', '“' + state.q + '”');
    $('#chips').innerHTML = c.join('');
  }

  function setFilter(patch) {
    Object.assign(state, patch);
    syncControls();
    render();
    saveHash();
  }

  function saveHash() {
    const p = new URLSearchParams();
    for (const k of ['list', 'genre', 'language', 'country', 'from', 'to', 'q', 'decade']) if (state[k]) p.set(k, state[k]);
    if (state.person) { p.set('person', state.person.name); p.set('role', state.person.role); }
    const h = p.toString();
    history.replaceState(null, '', h ? '#' + h : location.pathname + location.search);
  }
  function loadHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    for (const k of ['list', 'genre', 'language', 'country', 'from', 'to', 'q', 'decade']) if (p.get(k)) state[k] = p.get(k);
    if (p.get('person')) state.person = { name: p.get('person'), role: p.get('role') === 'cast' ? 'cast' : 'directors' };
  }

  // ------------------------------------------------------------------ render
  function render() {
    filtered = FILMS.filter((f) => matches(f));
    buildFilterOptions();
    chips();
    renderStats();
    renderPanels();
    renderFilms();
    Map_.update();
  }

  function renderStats() {
    const fs = filtered;
    const mins = fs.reduce((a, f) => a + (f.runtime || 0), 0);
    const ctry = new Set(fs.flatMap((f) => f.countries)).size;
    const langs = new Set(fs.map((f) => f.languages[0]).filter(Boolean)).size;
    const dirs = new Set(fs.flatMap((f) => f.directors.map((p) => p.name))).size;
    const s = [
      [fs.length.toLocaleString(), 'Films'],
      [Math.round(mins / 60).toLocaleString(), 'Hours'],
      [ctry, 'Countries'],
      [langs, 'Languages'],
      [dirs, 'Directors'],
      [fmt1(avg(fs.map((f) => f._mine))), 'My average'],
    ];
    $('#stats').innerHTML = s.map(([b, l]) => `<div class="stat"><b>${b}</b><span>${l}</span></div>`).join('');
  }

  // ---------- panels
  const panelState = {};
  function renderPanels() {
    const host = $('#panels');
    if (!host.children.length) {
      host.innerHTML = Object.entries(FACETS).map(([key, def]) => `
        <article class="panel" data-panel="${key}">
          <div class="panel__head"><h3 class="panel__title">${def.title}</h3><span class="panel__total"></span></div>
          <div class="panel__tools">
            <input type="search" placeholder="Filter ${def.title.toLowerCase()}…" data-role="q" aria-label="Filter ${def.title}">
            <select data-role="sort" aria-label="Sort ${def.title}">
              <option value="count">Most watched</option>
              <option value="rating">My rating</option>
              <option value="name">A–Z</option>
              ${key === 'decades' ? '<option value="name-desc">Newest first</option>' : ''}
            </select>
          </div>
          <ul class="rows"></ul>
          <div class="panel__foot"><span class="muted small" data-role="info"></span><button class="linkbtn" data-role="more" type="button">Show all</button></div>
        </article>`).join('');
      for (const [key, def] of Object.entries(FACETS)) {
        panelState[key] = { q: '', sort: def.defaultSort || 'count', all: false };
        const el = host.querySelector(`[data-panel="${key}"]`);
        el.querySelector('[data-role=sort]').value = panelState[key].sort;
        el.querySelector('[data-role=q]').addEventListener('input', (e) => { panelState[key].q = e.target.value; renderPanel(key); });
        el.querySelector('[data-role=sort]').addEventListener('change', (e) => { panelState[key].sort = e.target.value; renderPanel(key); });
        el.querySelector('[data-role=more]').addEventListener('click', () => { panelState[key].all = !panelState[key].all; renderPanel(key); });
        el.querySelector('.rows').addEventListener('click', (e) => {
          const li = e.target.closest('[data-v]');
          if (li) onFacetClick(key, li.dataset.v);
        });
      }
    }
    for (const key of Object.keys(FACETS)) renderPanel(key);
  }

  function facetActive(key, v) {
    const def = FACETS[key];
    if (def.filter === 'listTitle') return state.list && DATA.lists[state.list]?.title === v;
    if (def.filter) return state[def.filter] === v;
    return state.person && state.person.role === def.person && state.person.name === v;
  }

  function renderPanel(key) {
    const def = FACETS[key], ps = panelState[key];
    const el = $(`[data-panel="${key}"]`);
    // a facet that is itself filtered keeps showing its siblings, so you can switch between them
    const exceptMap = { genre: 'genre', country: 'country', language: 'language', decade: 'decade', listTitle: 'list' };
    const base = def.filter && !def.profile ? FILMS.filter((f) => matches(f, exceptMap[def.filter])) : filtered;
    const groups = new Map();
    for (const f of base) for (const v of new Set(def.values(f))) {
      if (!v) continue;
      let g = groups.get(v);
      if (!g) groups.set(v, (g = { v, n: 0, r: [] }));
      g.n++;
      if (f._mine != null) g.r.push(f._mine);
    }
    let rows = [...groups.values()].map((g) => ({ ...g, avg: avg(g.r) }));
    const q = norm(ps.q);
    if (q) rows = rows.filter((r) => norm(r.v).includes(q));
    const by = {
      count: (a, b) => b.n - a.n || (b.avg ?? 0) - (a.avg ?? 0) || a.v.localeCompare(b.v),
      rating: (a, b) => ((b.n >= 2) - (a.n >= 2)) || (b.avg ?? 0) - (a.avg ?? 0) || b.n - a.n,
      name: (a, b) => a.v.localeCompare(b.v),
      'name-desc': (a, b) => b.v.localeCompare(a.v),
    }[ps.sort];
    rows.sort(by);
    const total = rows.length;
    const max = Math.max(1, ...rows.map((r) => r.n));
    const shown = ps.all ? rows : rows.slice(0, def.limit);
    el.querySelector('.panel__total').textContent = total ? total.toLocaleString() : '';
    el.querySelector('.rows').innerHTML = shown.length ? shown.map((r) => `
      <li class="rowi${facetActive(key, r.v) ? ' is-active' : ''}" data-v="${esc(r.v)}" title="${esc(r.v)} — ${plural(r.n, 'film')}${r.avg != null ? ', my average ' + fmt1(r.avg) : ''}">
        <span class="rowi__name">${esc(r.v)} <em>(${r.n})</em></span>
        <span class="rowi__meta">${r.avg != null ? fmt1(r.avg) : ''}</span>
        <span class="rowi__bar" style="width:${(r.n / max) * 100}%"></span>
      </li>`).join('') : '<li class="empty">Nothing here with these filters.</li>';
    el.querySelector('[data-role=info]').textContent = ps.sort === 'rating' ? 'My average /10 · 2+ films first' : 'Right: my average /10';
    const more = el.querySelector('[data-role=more]');
    more.hidden = total <= def.limit;
    more.textContent = ps.all ? 'Show less' : `Show all ${total}`;
  }

  function onFacetClick(key, v) {
    const def = FACETS[key];
    if (def.person) return openPerson(v, def.person);
    if (def.profile) return openFacet(key, v);
    if (def.filter === 'listTitle') {
      const k = Object.keys(DATA.lists).find((k) => DATA.lists[k].title === v);
      return setFilter({ list: state.list === k ? '' : k });
    }
    setFilter({ [def.filter]: state[def.filter] === v ? '' : v });
  }

  // ---------- films
  let filmsShown = 60;
  let filmsView = store.get('view', 'grid');
  function sortedFilms() {
    const s = $('#films-sort').value;
    const fs = [...filtered];
    const num = (x) => (x == null ? -Infinity : x);
    const cmp = {
      recent: (a, b) => a.recent - b.recent,
      mine: (a, b) => num(b._mine) - num(a._mine) || num(b.imdbAvg) - num(a.imdbAvg),
      imdb: (a, b) => num(b.imdbAvg) - num(a.imdbAvg),
      lb: (a, b) => num(b.lbAvg) - num(a.lbAvg),
      'year-desc': (a, b) => (b.year || 0) - (a.year || 0),
      'year-asc': (a, b) => (a.year || 9999) - (b.year || 9999),
      title: (a, b) => a.title.localeCompare(b.title),
      best: (a, b) => (a.ranks.best ?? 1e9) - (b.ranks.best ?? 1e9),
      arthouse: (a, b) => (a.ranks.arthouse ?? 1e9) - (b.ranks.arthouse ?? 1e9),
    }[s];
    fs.sort(cmp);
    if (s === 'best' || s === 'arthouse') return fs.filter((f) => f.ranks[s] != null).concat(fs.filter((f) => f.ranks[s] == null));
    return fs;
  }

  function cardHtml(f, badge) {
    const img = poster(f);
    return `<button class="card" data-film="${esc(f.id)}" type="button">
      <div class="card__img">${img ? `<img loading="lazy" src="${esc(img)}" alt="" onerror="this.remove()">` : ''}${badge ? `<span class="card__badge">${badge}</span>` : ''}</div>
      <div class="card__title">${esc(f.title)}</div>
      <div class="card__sub">${f.year || ''}${f.directors[0] ? ' · ' + esc(f.directors[0].name) : ''}</div>
    </button>`;
  }

  function renderFilms() {
    const host = $('#films');
    const s = $('#films-sort').value;
    const fs = sortedFilms();
    $('#films-count').textContent = fs.length.toLocaleString();
    const shown = fs.slice(0, filmsShown);
    host.className = 'films ' + filmsView;
    $$('#films-view button').forEach((b) => b.classList.toggle('is-on', b.dataset.view === filmsView));
    const badge = (f) => {
      if ((s === 'best' || s === 'arthouse') && f.ranks[s]) return '#' + f.ranks[s];
      if (f._mine != null) return fmt1(f._mine).replace('.0', '');
      return '';
    };
    if (filmsView === 'grid') {
      host.innerHTML = shown.map((f) => cardHtml(f, badge(f))).join('') || '<p class="empty">No films match these filters.</p>';
    } else {
      host.innerHTML = `<div class="lrow lhead"><span></span><span class="eyebrow">Title</span><span class="eyebrow lrow__d">Director · country</span><span class="eyebrow lrow__n">Mine</span><span class="eyebrow lrow__n">IMDb</span><span class="eyebrow lrow__n hide-sm">LB</span></div>` +
        shown.map((f) => `<div class="lrow" data-film="${esc(f.id)}">
          ${poster(f, 90) ? `<img loading="lazy" src="${esc(poster(f, 90))}" alt="">` : '<span></span>'}
          <span class="lrow__t">${esc(f.title)} <em>${f.year || ''}</em></span>
          <span class="lrow__d">${esc(f.directors.map((p) => p.name).join(', '))}${f.countries.length ? ' · ' + esc(f.countries.slice(0, 2).join(' / ')) : ''}</span>
          <span class="lrow__n">${f._mine ?? '–'}</span>
          <span class="lrow__n">${f.imdbAvg ?? '–'}</span>
          <span class="lrow__n hide-sm">${f.lbAvg != null ? f.lbAvg.toFixed(1) : '–'}</span>
        </div>`).join('');
    }
    $('#films-more').hidden = fs.length <= filmsShown;
    $('#films-more').textContent = `Show more (${(fs.length - filmsShown).toLocaleString()} left)`;
  }

  // ------------------------------------------------------------------ modal
  const modal = $('#modal');
  const filmById = (id) => FILMS.find((f) => f.id === id);
  function openModal(html) {
    $('#modal-body').innerHTML = html;
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) e.target.closest('dialog').close();
    const fEl = e.target.closest('[data-film]');
    if (fEl) { const f = filmById(fEl.dataset.film); if (f) openFilm(f); return; }
    const pEl = e.target.closest('[data-person]');
    if (pEl) { openPerson(pEl.dataset.person, pEl.dataset.role); return; }
    const fil = e.target.closest('[data-setfilter]');
    if (fil) { const [k, v] = [fil.dataset.setfilter, fil.dataset.value]; modal.close(); setFilter({ [k]: v }); document.getElementById('panels-section').scrollIntoView(); return; }
    const chip = e.target.closest('[data-clear]');
    if (chip) setFilter({ [chip.dataset.clear]: chip.dataset.clear === 'person' ? null : '' });
  });
  $$('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

  function ratingBox(label, val, sub, cls = '') {
    return `<div class="${cls}"><b>${val ?? '–'}${val != null && sub ? `<small>${sub}</small>` : ''}</b><span>${label}</span></div>`;
  }

  function openFilm(f) {
    const people = (arr, role) => arr.map((p) => `<button class="plink" data-person="${esc(p.name)}" data-role="${role}">${esc(p.name)}</button>`).join(', ');
    const tags = (arr, key) => arr.map((v) => `<button class="tag" data-setfilter="${key}" data-value="${esc(v)}">${esc(v)}</button>`).join('');
    const lists = tasteLists(f).map((k) => `<span class="tag tag--accent">${esc(DATA.lists[k]?.title || k)}${f.ranks[k] ? ' #' + f.ranks[k] : ''}</span>`).join('');
    const img = poster(f, 500);
    openModal(`
      <div class="film">
        <div class="film__poster">${img ? `<img src="${esc(img)}" alt="" onerror="this.remove()">` : ''}</div>
        <div>
          <div class="eyebrow">${[f.year, f.runtime ? f.runtime + ' min' : null, f.countries.join(' / ')].filter(Boolean).map(esc).join(' · ')}</div>
          <h3 class="film__title">${esc(f.title)}</h3>
          ${f.orig && f.orig !== f.title ? `<div class="film__orig">${esc(f.orig)}</div>` : ''}
          <div class="ratings">
            ${ratingBox('My IMDb', f.myImdb, '/10', 'mine')}
            ${ratingBox('My Letterboxd', f.myLb != null ? (f.myLb / 2).toString() : null, '/5', 'mine')}
            ${ratingBox('IMDb', f.imdbAvg, f.imdbVotes ? ` ${Intl.NumberFormat(undefined, { notation: 'compact' }).format(f.imdbVotes)}` : '')}
            ${ratingBox('Letterboxd', f.lbAvg != null ? f.lbAvg.toFixed(2) : null, '/5')}
          </div>
          ${f.myLb != null ? `<div class="stars" title="My Letterboxd rating">${stars(f.myLb)}</div>` : ''}
          ${f.tagline ? `<p class="tagline">${esc(f.tagline)}</p>` : ''}
          ${f.synopsis ? `<p class="synopsis">${esc(f.synopsis)}</p>` : ''}
          <dl class="kv">
            ${f.watched ? `<dt>Watched</dt><dd>${esc(new Date(f.watched + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }))}</dd>` : ''}
            ${f.directors.length ? `<dt>Director${f.directors.length > 1 ? 's' : ''}</dt><dd>${people(f.directors, 'directors')}</dd>` : ''}
            ${f.cast.length ? `<dt>Cast</dt><dd>${people(f.cast.slice(0, 10), 'cast')}</dd>` : ''}
            ${f.genres.length ? `<dt>Genres</dt><dd>${tags(f.genres, 'genre')}</dd>` : ''}
            ${f.countries.length ? `<dt>Country</dt><dd>${tags(f.countries, 'country')}<span class="muted small">${f.countryRule ? ' matched on ' + esc(f.countryRule) : ''}</span></dd>` : ''}
            ${f.prodCountries?.length ? `<dt>Produced in</dt><dd class="muted">${esc(f.prodCountries.join(' · '))}</dd>` : ''}
            ${f.languages.length ? `<dt>Language</dt><dd>${tags(f.languages.slice(0, 1), 'language')}${f.languages.length > 1 ? `<span class="muted small"> also ${esc(f.languages.slice(1).join(', '))}</span>` : ''}</dd>` : ''}
            ${f.themes?.length ? `<dt>Themes</dt><dd class="muted">${esc(f.themes.join(' · '))}</dd>` : ''}
            ${lists ? `<dt>In my lists</dt><dd>${lists}</dd>` : ''}
          </dl>
          <div class="outlinks">
            ${lbUrl(f) ? `<a class="btn btn--ghost" href="${lbUrl(f)}" target="_blank" rel="noopener">Letterboxd ↗</a>` : ''}
            ${imdbUrl(f) ? `<a class="btn btn--ghost" href="${imdbUrl(f)}" target="_blank" rel="noopener">IMDb ↗</a>` : ''}
          </div>
        </div>
      </div>`);
  }

  function openPerson(name, role) {
    const films = FILMS.filter((f) => (f[role] || []).some((p) => p.name === name)).sort((a, b) => (b.year || 0) - (a.year || 0));
    const p = films.flatMap((f) => f[role]).find((x) => x.name === name && (x.lb || x.imdb)) || { name };
    // the same person may have other roles too
    const otherRole = role === 'directors' ? 'cast' : 'directors';
    const other = FILMS.filter((f) => (f[otherRole] || []).some((x) => x.name === name));
    const links = personUrl(p);
    const r = avg(films.map((f) => f._mine));
    const years = films.map((f) => f.year).filter(Boolean);
    const countries = countValues(films, (f) => f.countries);
    const genres = countValues(films, (f) => f.genres);
    const top = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([v, n]) => `${esc(v)} (${n})`).join(', ');
    const best = films.filter((f) => f._mine != null).sort((a, b) => b._mine - a._mine)[0];
    openModal(`
      <div class="eyebrow">${role === 'directors' ? 'Director' + (p.country ? ' · ' + esc(p.country) : '') : 'Actor'}${other.length ? ` · also ${role === 'directors' ? 'acted in' : 'directed'} ${plural(other.length, 'film')} I watched` : ''}</div>
      <h3 class="film__title">${esc(name)}</h3>
      <div class="ratings">
        ${ratingBox('Films watched', films.length)}
        ${ratingBox('My average', r != null ? fmt1(r) : null, '/10', 'mine')}
        ${ratingBox('IMDb average', fmt1(avg(films.map((f) => f.imdbAvg))), '/10')}
        ${ratingBox('Years', years.length ? `${Math.min(...years)}–${String(Math.max(...years)).slice(2)}` : null)}
      </div>
      <dl class="kv">
        ${countries.size ? `<dt>Countries</dt><dd>${top(countries)}</dd>` : ''}
        ${genres.size ? `<dt>Genres</dt><dd>${top(genres)}</dd>` : ''}
        ${best ? `<dt>My favourite</dt><dd><button class="plink" data-film="${esc(best.id)}">${esc(best.title)}</button> (${best._mine}/10)</dd>` : ''}
      </dl>
      <div class="outlinks">
        <button class="btn btn--ink" type="button" id="person-filter">Show only these films</button>
        ${links.lb ? `<a class="btn btn--ghost" href="${links.lb}" target="_blank" rel="noopener">Letterboxd ↗</a>` : ''}
        ${links.imdb ? `<a class="btn btn--ghost" href="${links.imdb}" target="_blank" rel="noopener">IMDb ↗</a>` : ''}
      </div>
      <div class="person__films">${films.map((f) => cardHtml(f, f._mine != null ? String(f._mine) : '')).join('')}</div>
    `);
    $('#person-filter').addEventListener('click', () => {
      modal.close();
      setFilter({ person: { name, role } });
      document.getElementById('films-section').scrollIntoView();
    });
  }

  // profile of a country, language or decade: same layout as a person's
  function openFacet(key, v) {
    const def = FACETS[key];
    const listKey = key === 'lists' ? Object.keys(DATA.lists).find((k) => DATA.lists[k].title === v) : null;
    // a list keeps its own order (rank); everything else goes newest first
    const films = FILMS.filter((f) => def.values(f).includes(v))
      .sort(listKey ? (a, b) => (a.ranks[listKey] ?? 1e9) - (b.ranks[listKey] ?? 1e9) : (a, b) => (b.year || 0) - (a.year || 0));
    const r = avg(films.map((f) => f._mine));
    const years = films.map((f) => f.year).filter(Boolean);
    const top = (fn, role, n = 5) => [...countValues(films, fn)].sort((a, b) => b[1] - a[1]).slice(0, n)
      .map(([x, c]) => (role ? `<button class="plink" data-person="${esc(x)}" data-role="${role}">${esc(x)}</button>` : esc(x)) + ` (${c})`).join(', ');
    const rows = [
      ['Directors', top((f) => f.directors.map((p) => p.name), 'directors')],
      ['Actors', top((f) => f.cast.slice(0, 8).map((p) => p.name), 'cast')],
      key !== 'genres' && ['Genres', top((f) => f.genres)],
      key !== 'countries' && ['Countries', top((f) => f.countries)],
      key !== 'languages' && ['Languages', top((f) => (f.languages[0] ? [f.languages[0]] : []))],
      key !== 'decades' && ['Decades', top((f) => (f.year ? [decade(f.year)] : []))],
    ].filter((x) => x && x[1]);
    const best = films.filter((f) => f._mine != null).sort((a, b) => b._mine - a._mine)[0];
    openModal(`
      <div class="eyebrow">${def.profile}${listKey && DATA.lists[listKey].url ? ` · <a href="${esc(DATA.lists[listKey].url)}" target="_blank" rel="noopener">on Letterboxd ↗</a>` : ''}</div>
      <h3 class="film__title">${esc(v)}</h3>
      <div class="ratings">
        ${ratingBox('Films watched', films.length)}
        ${ratingBox('My average', r != null ? fmt1(r) : null, '/10', 'mine')}
        ${ratingBox('IMDb average', fmt1(avg(films.map((f) => f.imdbAvg))), '/10')}
        ${ratingBox('Years', years.length ? `${Math.min(...years)}–${String(Math.max(...years)).slice(2)}` : null)}
      </div>
      <dl class="kv">
        ${rows.map(([k, x]) => `<dt>${k}</dt><dd>${x}</dd>`).join('')}
        ${best ? `<dt>My favourite</dt><dd><button class="plink" data-film="${esc(best.id)}">${esc(best.title)}</button> (${best._mine}/10)</dd>` : ''}
      </dl>
      <div class="outlinks">
        <button class="btn btn--ink" type="button" id="facet-filter">Show only these films</button>
      </div>
      <div class="person__films">${films.map((f) => cardHtml(f, listKey && f.ranks[listKey] ? '#' + f.ranks[listKey] : f._mine != null ? String(f._mine) : '')).join('')}</div>
    `);
    $('#facet-filter').addEventListener('click', () => {
      modal.close();
      setFilter(listKey ? { list: listKey } : { [def.filter]: v });
      document.getElementById('films-section').scrollIntoView();
    });
  }

  // ------------------------------------------------------------------ map
  const Map_ = (() => {
    let map, geo, layerByKey = {}, centers = {}, posterLayer, labelLayer, selected = null;
    const RAMP = ['#ffe7dc', '#ffc4ad', '#ff9e7e', '#ff7448', '#ff4612', '#c92f05'];
    let counts = new Map();
    const keyOf = (feat) => String(feat.id ?? feat.properties.name);

    function color(n, max) {
      if (!n) return '#e4e1da';
      const t = Math.log(n) / Math.log(Math.max(2, max));
      return RAMP[Math.min(RAMP.length - 1, Math.floor(t * (RAMP.length - 1) + 0.0001))];
    }

    function bigCenter(layer) {
      // centre of the largest ring, so France sits in Europe and the US is not pulled to Alaska
      let best = null, bestA = -1;
      const walk = (ll) => {
        if (ll.length && ll[0] && ll[0].lat !== undefined) {
          const b = L.latLngBounds(ll); const a = (b.getNorth() - b.getSouth()) * (b.getEast() - b.getWest());
          if (a > bestA) { bestA = a; best = b; }
        } else ll.forEach(walk);
      };
      walk(layer.getLatLngs());
      return best ? best.getCenter() : layer.getBounds().getCenter();
    }

    // rings that cross the antimeridian (Russia, Fiji, the Aleutians) would draw as bands across the map
    function unwrapDateline(feat) {
      const g = feat.geometry; if (!g) return;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      let sum = 0, n = 0;
      polys.forEach((p) => p[0].forEach(([x]) => { sum += x; n++; }));
      const east = n && sum / n > 0;
      polys.forEach((p) => p.forEach((ring) => {
        let min = Infinity, max = -Infinity;
        ring.forEach(([x]) => { if (x < min) min = x; if (x > max) max = x; });
        if (max - min > 180) ring.forEach((pt) => { if (east && pt[0] < 0) pt[0] += 360; if (!east && pt[0] > 0) pt[0] -= 360; });
      }));
    }

    async function init() {
      map = L.map('map', { worldCopyJump: false, minZoom: 2, maxZoom: 7, scrollWheelZoom: false, wheelPxPerZoomLevel: 120, zoomSnap: 0.5, attributionControl: false, maxBounds: [[-75, -200], [86, 200]], maxBoundsViscosity: 0.8 })
        .setView([30, 15], 2);
      const topo = await (await fetch('assets/vendor/countries-50m.json')).json();
      const fc = topojson.feature(topo, topo.objects.countries);
      fc.features = fc.features.filter((f) => f.properties.name !== 'Antarctica');
      fc.features.forEach(unwrapDateline);
      geo = L.geoJSON(fc, {
        style: () => ({ weight: 0.6, color: '#fbfaf8', fillOpacity: 1, fillColor: '#e4e1da' }),
        onEachFeature: (feat, layer) => {
          const k = keyOf(feat);
          layerByKey[k] = layer;
          layer.on('mouseover', () => layer.setStyle({ weight: 1.6, color: '#111' }));
          layer.on('mouseout', () => layer.setStyle({ weight: k === selected ? 1.6 : 0.6, color: k === selected ? '#111' : '#fbfaf8' }));
          layer.on('click', () => openCountry(k, feat.properties.name));
        },
      }).addTo(map);
      for (const [k, l] of Object.entries(layerByKey)) centers[k] = bigCenter(l);
      // the page scrolls past the map; wheel-zoom only once the map has been clicked
      map.on('click focus', () => map.scrollWheelZoom.enable());
      map.getContainer().addEventListener('mouseleave', () => map.scrollWheelZoom.disable());
      window.kinomanMap = map;
      posterLayer = L.layerGroup().addTo(map);
      labelLayer = L.layerGroup().addTo(map);
      map.on('zoomend', drawMarkers);
      update();
    }

    // code -> {name (Letterboxd), films[]}
    function group() {
      const g = new Map();
      for (const f of filtered) f.countryCodes.forEach((code, i) => {
        let e = g.get(code);
        if (!e) g.set(code, (e = { name: f.countries[i], films: [] }));
        e.films.push(f);
      });
      return g;
    }

    function update() {
      if (!geo) return;
      counts = group();
      const max = Math.max(1, ...[...counts.values()].map((e) => e.films.length));
      for (const [k, layer] of Object.entries(layerByKey)) {
        const e = counts.get(k);
        const n = e ? e.films.length : 0;
        layer.setStyle({ fillColor: color(n, max), weight: k === selected ? 1.6 : 0.6, color: k === selected ? '#111' : '#fbfaf8' });
        layer.unbindTooltip();
        const nm = e ? e.name : layer.feature.properties.name;
        layer.bindTooltip(`${esc(nm)}${n ? ` (${n})` : ''}`, { className: 'km-tip', sticky: true, direction: 'top', offset: [0, -8] });
      }
      const steps = [1, ...RAMP.slice(1).map((_, i) => Math.round(Math.exp(((i + 1) / (RAMP.length - 1)) * Math.log(Math.max(2, max)))))];
      $('#map-legend').innerHTML = `Films per country<div class="ramp">${RAMP.map((c) => `<i style="background:${c}"></i>`).join('')}</div><div class="ends"><span>1</span><span>${max}</span></div>`;
      void steps;
      drawMarkers();
      if (selected) {
        const e = counts.get(selected);
        if (e) openCountry(selected, e.name, true); else closeSide();
      }
    }

    function drawMarkers() {
      posterLayer.clearLayers();
      labelLayer.clearLayers();
      const z = map.getZoom();
      const entries = [...counts.entries()].filter(([k]) => centers[k]);
      if (z < 3.5) {
        // labels with counts for the larger groups
        for (const [k, e] of entries) {
          if (e.films.length < (z < 2.5 ? 4 : 2)) continue;
          L.marker(centers[k], { interactive: false, icon: L.divIcon({ className: 'km-label', html: `<span>${e.films.length}</span>`, iconSize: [0, 0] }) }).addTo(labelLayer);
        }
        return;
      }
      // zoomed in: little posters in a sunflower around each country's centre
      const size = z >= 6 ? 34 : z >= 5 ? 26 : z >= 4 ? 20 : 15;
      const cap = z >= 6 ? 200 : z >= 5 ? 80 : 30;
      const golden = Math.PI * (3 - Math.sqrt(5));
      const bounds = map.getBounds().pad(0.3);
      for (const [k, e] of entries) {
        if (!bounds.contains(centers[k])) continue;
        const c = map.latLngToLayerPoint(centers[k]);
        const fs = [...e.films].sort((a, b) => (b._mine ?? 0) - (a._mine ?? 0)).slice(0, cap);
        fs.forEach((f, i) => {
          const r = size * 0.78 * Math.sqrt(i);
          const pt = L.point(c.x + r * Math.cos(i * golden), c.y + r * Math.sin(i * golden));
          const img = poster(f, 70);
          L.marker(map.layerPointToLatLng(pt), {
            icon: L.divIcon({ className: 'km-poster', html: `<div style="background-image:url('${img}')"></div>`, iconSize: [size * 0.68, size] }),
            title: `${f.title} (${f.year || ''})`,
            riseOnHover: true,
          }).on('click', () => openFilm(f)).addTo(posterLayer);
        });
      }
    }

    function closeSide() { selected = null; $('#map-side').hidden = true; update(); }

    function openCountry(k, mapName, quiet = false) {
      const e = counts.get(k);
      const prev = selected;
      selected = k;
      if (prev !== k && !quiet) update();
      const side = $('#map-side');
      side.hidden = false;
      const name = e ? e.name : mapName;
      const fs = e ? [...e.films].sort((a, b) => (b._mine ?? 0) - (a._mine ?? 0) || (b.year || 0) - (a.year || 0)) : [];
      side.innerHTML = `
        <button class="modal__close" type="button" aria-label="Close" id="side-close">×</button>
        <div class="eyebrow">${plural(fs.length, 'film')}</div>
        <h3>${esc(name)}</h3>
        <div class="side-actions">
          ${fs.length ? `<button class="btn btn--ink" type="button" id="side-filter">${state.country === name ? 'Clear filter' : 'Filter page'}</button>` : ''}
          ${fs.length ? `<button class="btn btn--ghost" type="button" id="side-zoom">Zoom in</button>` : ''}
        </div>
        ${fs.length ? '' : '<p class="empty">No films from here yet with these filters.</p>'}
        <div class="person__films">${fs.map((f) => cardHtml(f, f._mine != null ? String(f._mine) : '')).join('')}</div>`;
      $('#side-close').onclick = closeSide;
      const sf = $('#side-filter');
      if (sf) sf.onclick = () => setFilter({ country: state.country === name ? '' : name });
      const sz = $('#side-zoom');
      if (sz) sz.onclick = () => map.flyTo(centers[k], Math.max(map.getZoom(), 5), { duration: 0.8 });
    }

    return { init, update: () => update(), invalidate: () => map && map.invalidateSize() };
  })();

  // ------------------------------------------------------------------ wire up
  function wire() {
    const bind = (id, key, ev = 'change') => $(id).addEventListener(ev, (e) => setFilter({ [key]: e.target.value.trim() }));
    bind('#f-list', 'list');
    bind('#f-genre', 'genre');
    bind('#f-language', 'language');
    bind('#f-country', 'country');
    bind('#f-from', 'from');
    bind('#f-to', 'to');
    let t;
    $('#f-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => setFilter({ q: e.target.value.trim() }), 160); });
    $('#f-reset').addEventListener('click', () => setFilter({ list: '', genre: '', language: '', country: '', from: '', to: '', q: '', decade: '', person: null }));
    $('#films-sort').value = store.get('sort', 'recent');
    $('#films-sort').addEventListener('change', (e) => { store.set('sort', e.target.value); filmsShown = 60; renderFilms(); });
    $('#films-more').addEventListener('click', () => { filmsShown += 120; renderFilms(); });
    $('#films').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.closest('[data-film]')?.click(); });
    $$('#films-view button').forEach((b) => b.addEventListener('click', () => { filmsView = b.dataset.view; store.set('view', filmsView); renderFilms(); }));
  }

  (async function main() {
    const setTop = () => document.documentElement.style.setProperty('--topbar', $('.topbar').offsetHeight + 'px');
    setTop(); new ResizeObserver(setTop).observe($('.topbar'));
    wire();
    try {
      setData(await loadData());
    } catch (e) {
      document.querySelector('main').innerHTML = `<section class="section"><h2 class="h2">No data</h2><p>Could not load <code>data/films.json</code> (${esc(e.message)}). If you opened index.html straight from disk, serve the folder instead: <code>python3 -m http.server</code>.</p></section>`;
      return;
    }
    loadHash();
    syncControls();
    render();
    Map_.init().catch((e) => { $('#map').innerHTML = `<p class="empty" style="padding:20px">Map failed to load: ${esc(e.message)}</p>`; });
  })();
})();
