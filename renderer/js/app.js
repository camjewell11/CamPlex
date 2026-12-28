// App shell: sign-in gate, navigation, routing, and preferences.
import { Plex } from './plex.js';
import { h, svg } from './util.js';
import { setAmbient } from './ambient.js';
import { renderSignIn } from './views/signin.js';
import { renderWhosWatching } from './views/whos.js';
import { renderHome } from './views/home.js';
import { renderLibrary } from './views/library.js';
import { renderDetail } from './views/detail.js';
import { renderPlayer } from './views/player.js';
import { renderSettings } from './views/settings.js';
import { renderSearch } from './views/search.js';
import { attachSuggest } from './suggest.js';
import { renderPlaylists, collectionView } from './views/collection.js';
import { renderWatchlist, renderDiscover } from './views/watchlist.js';
import * as pip from './pip.js';
import { initCompanion } from './remote.js';
import { renderAlbum, renderArtist } from './views/music.js';
import { renderLiveGuide, renderLivePlayer } from './views/live.js';
import { initUpdates } from './updates.js';
import { applySubtitleStyle } from './substyle.js';
import { canSave, initOffline, loadOffline } from './offline.js';
import { renderDownloads } from './views/downloads.js';
import { renderOfflinePlayer } from './views/offline-player.js';

export const state = { plex: null, sections: [], audioSections: [], dvr: null, prefs: null, server: null, offline: false };

export async function savePrefs() {
  await window.marquee.settings.set(state.prefs);
}

// Genres for the featured carousel on Home. A title must have at least one genre from include and
// none from exclude. These are Plex genre names, so one list works for every library. alwaysShow
// holds ratingKeys of shows the user features whatever their genres. rev counts the changes to
// these defaults that upgradeFeatured() applies to saved settings.
export const DEFAULT_FEATURED = {
  rev: 2,
  include: ['Action', 'Action/Adventure', 'Adventure', 'Crime', 'Drama', 'Fantasy', 'Mystery', 'Sci-Fi & Fantasy', 'Science Fiction', 'Suspense', 'Thriller', 'War', 'War & Politics', 'Western'],
  exclude: ['Children', 'Family', 'Food', 'Game Show', 'Home and Garden', 'Horror', 'Kids', 'Musical', 'Reality', 'Romance', 'Soap', 'Talk', 'Talk Show', 'Travel'],
  alwaysShow: [],
};

// Brings featured settings saved by an older version up to date. Each step changes only the genres
// that the matching change to the defaults touched, so the user's own edits stay.
function upgradeFeatured(f) {
  const move = (name, to) => {
    const from = to === 'include' ? 'exclude' : 'include';
    f[from] = f[from].filter((n) => n !== name);
    if (!f[to].includes(name)) f[to] = [...f[to], name].sort();
  };
  let changed = false;
  if ((f.rev || 1) < 2) {
    f.exclude = f.exclude.filter((n) => n !== 'Documentary');
    move('Fantasy', 'include');
    move('Horror', 'exclude');
    f.alwaysShow ||= [];
    f.rev = 2;
    changed = true;
  }
  return changed;
}

const UPCOMING_ROW = () => ({ id: 'upcoming', type: 'upcoming', title: 'Coming up', visible: true });

export function defaultPrefs(sections, hubs) {
  const rows = [{ id: 'continue', type: 'continue', title: 'Continue watching', visible: true }, UPCOMING_ROW()];
  for (const s of sections) {
    rows.push({
      id: `recent-${s.key}`,
      type: 'filter',
      title: s.type === 'show' ? `New episodes in ${s.title}` : `Recently added to ${s.title}`,
      section: s.key,
      sort: s.type === 'show' ? 'episode.addedAt:desc' : 'addedAt:desc',
      unwatched: false,
      visible: true,
    });
  }
  for (const hub of hubs.filter((x) => x.context === 'hub.custom.collection')) {
    const sec = sections.find((s) => hub.hubIdentifier?.startsWith(`custom.collection.${s.key}.`));
    rows.push({ id: `hub-${hub.hubIdentifier}`, type: 'hub', title: sec ? `${hub.title} in ${sec.title}` : hub.title, key: hub.key, visible: true });
  }
  const movies = sections.find((s) => s.type === 'movie');
  if (movies) {
    rows.push({ id: 'custom-toprated', type: 'filter', title: 'Highly rated, not yet watched', section: movies.key, sort: 'audienceRating:desc', unwatched: true, visible: true });
    rows.push({ id: 'custom-random', type: 'filter', title: 'Something different tonight', section: movies.key, sort: 'random', unwatched: true, visible: true });
  }
  return { upcomingRow: true, themeMusic: true, autoplayNext: true, fullscreenPlayer: false, stillWatching: 3, ambientOnHover: true, quality: 'original', featured: structuredClone(DEFAULT_FEATURED), rows };
}

const ROUTES = [
  [/^#\/home$/, () => renderHome],
  [/^#\/library\/(\w+)$/, () => renderLibrary],
  [/^#\/item\/(\w+)$/, () => renderDetail],
  [/^#\/play\/(\w+)$/, () => renderPlayer],
  [/^#\/settings$/, () => renderSettings],
  [/^#\/search$/, () => renderSearch],
  [/^#\/playlists$/, () => renderPlaylists],
  [/^#\/watchlist$/, () => renderWatchlist],
  [/^#\/discover\/(\w+)$/, () => renderDiscover],
  [/^#\/playlist\/(\w+)$/, () => collectionView('playlist')],
  [/^#\/collection\/(\w+)$/, () => collectionView('collection')],
  [/^#\/album\/(\w+)$/, () => renderAlbum],
  [/^#\/artist\/(\w+)$/, () => renderArtist],
  [/^#\/downloads$/, () => renderDownloads],
  [/^#\/offline\/(\d+)$/, () => renderOfflinePlayer],
  [/^#\/live$/, () => renderLiveGuide],
  [/^#\/live\/([\w.]+)$/, () => renderLivePlayer],
];

let cleanup = null;
let navEl, mainEl;

// ---------- background player ----------
// A player in picture-in-picture keeps playing when the user goes to another page. The router
// moves its elements into a hidden host (a <video> removed from the page would pause) and keeps
// its cleanup here until the user returns to it, closes the PiP window, or plays something else.
// A player in mini mode shows in this host, docked in the corner (see .bg-player in styles.css).
let parked = null;
let bgHost = null;
const host = () => {
  if (!bgHost) {
    bgHost = h('div', { class: 'bg-player' });
    document.body.append(bgHost);
  }
  return bgHost;
};
// moveBefore keeps a playing video's state; append is the fallback for older Chromium.
const moveInto = (parent, el) => (parent.moveBefore ? parent.moveBefore(el, null) : parent.append(el));
function runCleanup(c) {
  try {
    c();
  } catch (e) {
    console.error(e);
  }
}

// True while a player keeps playing outside the player page (the mini player or PiP).
export const playingInBackground = () => !!parked;

export function endBackground() {
  const c = parked;
  parked = null;
  if (!c) return;
  runCleanup(c);
  c.root.remove();
}

// Plays the next episode in the PiP window or the mini player while the user stays on another page.
export async function playInBackground(id, mode = 'pip', extra = '') {
  pip.hold();
  endBackground();
  try {
    const c = await renderPlayer(host(), { id, params: new URLSearchParams(`${mode}=1&bg=1${extra ? `&${extra}` : ''}`) });
    if (!c.keepAlive()) {
      runCleanup(c);
      c.root.remove();
      pip.close();
      return;
    }
    c.park(true);
    parked = c;
  } catch (e) {
    console.error(e);
    pip.close();
  }
}

async function route() {
  const [hashPath, query = ''] = (location.hash || '#/home').split('?');
  const params = new URLSearchParams(query);
  const match = ROUTES.find(([re]) => re.test(hashPath));
  const id = match ? hashPath.match(match[0])[1] : null;
  const isPlayer = !!match && hashPath.startsWith('#/play');
  if (cleanup) {
    const c = cleanup;
    cleanup = null;
    if (c.keepAlive?.() && !isPlayer) {
      endBackground();
      c.park(true);
      moveInto(host(), c.root);
      parked = c;
    } else runCleanup(c);
  }
  // Without the server, only the downloads work.
  const isOffline = /^#\/(downloads$|offline\/)/.test(hashPath);
  if (!match || (state.offline && !isOffline) || (isOffline && !canSave())) {
    location.hash = state.offline ? '#/downloads' : '#/home';
    return;
  }
  const isOfflinePlayer = hashPath.startsWith('#/offline/');
  if (isOfflinePlayer) endBackground();
  document.body.classList.toggle('playing', isPlayer || isOfflinePlayer || hashPath.startsWith('#/live/'));
  updateNav(hashPath);
  if (isPlayer && parked) {
    if (parked.ratingKey === id) {
      // Back to the player that's running in picture-in-picture.
      mainEl.replaceChildren();
      moveInto(mainEl, parked.root);
      cleanup = parked;
      parked = null;
      cleanup.park(false);
      return;
    }
    if (params.get('pip')) pip.hold();
    endBackground();
  }
  mainEl.replaceChildren();
  mainEl.scrollTop = 0;
  window.scrollTo(0, 0);
  const view = match[1]();
  try {
    cleanup = (await view(mainEl, { id, params })) || null;
  } catch (e) {
    console.error(e);
    mainEl.replaceChildren(errorPanel(e));
  }
}

export function errorPanel(e) {
  return h(
    'div',
    { class: 'notice glass' },
    h('h2', {}, 'This page could not load'),
    h('p', {}, e.message || String(e)),
    h('p', { class: 'muted' }, 'Check that Plex Media Server is running, then reload with Ctrl+R.'),
  );
}

function buildNav() {
  const links = [...state.sections, ...state.audioSections].map((s) => h('a', { href: `#/library/${s.key}`, 'data-route': `#/library/${s.key}` }, s.title));
  const input = h('input', { type: 'search', placeholder: 'Search movies and shows', 'aria-label': 'Search' });
  attachSuggest(input, {
    onSubmit: (q) => {
      location.hash = `#/search?q=${encodeURIComponent(q)}`;
      input.blur();
      setNavOpen(false);
    },
  });
  // On a phone, the links and search fold into a menu (see .navmenu in styles.css).
  const menuBtn = h('button', { class: 'iconlink navmenu', type: 'button', 'aria-label': 'Menu', 'aria-expanded': 'false', onClick: () => setNavOpen(!document.body.classList.contains('nav-open')) }, svg('menu', 20));
  navEl = h(
    'nav',
    { class: 'topnav' },
    h(
      'div',
      { class: 'navbar glass' },
      h('a', { class: 'wordmark', href: '#/home' }, 'Marquee'),
      h('a', { href: '#/home', 'data-route': '#/home' }, 'Home'),
      links,
      state.dvr ? h('a', { href: '#/live', 'data-route': '#/live' }, 'Live TV') : null,
      h('a', { href: '#/playlists', 'data-route': '#/playlists' }, 'Playlists'),
      h('a', { href: '#/watchlist', 'data-route': '#/watchlist' }, 'Watchlist'),
      h('label', { class: 'search' }, svg('search', 16), input),
      fullBtn,
      canSave() ? h('a', { class: 'iconlink', href: '#/downloads', 'data-route': '#/downloads', 'aria-label': 'Downloads', title: 'Downloads' }, svg('download', 18)) : null,
      h('a', { class: 'iconlink', href: '#/settings', 'data-route': '#/settings', 'aria-label': 'Settings', title: 'Settings' }, svg('settings', 18)),
      menuBtn,
    ),
  );
  document.addEventListener('click', (e) => {
    if (document.body.classList.contains('nav-open') && !navEl.contains(e.target)) setNavOpen(false);
  });
  return navEl;
}
// The bar without the server: the downloads, and a button that connects again.
function buildOfflineNav() {
  navEl = h(
    'nav',
    { class: 'topnav' },
    h(
      'div',
      { class: 'navbar glass' },
      h('a', { class: 'wordmark', href: '#/downloads' }, 'Marquee'),
      h('a', { href: '#/downloads', 'data-route': '#/downloads' }, 'Downloads'),
      h('span', { class: 'offline-note muted' }, `${state.server?.name || 'The Plex server'} isn't available`),
      h('button', { class: 'button glass small', onclick: () => location.reload() }, svg('refresh', 14), 'Try again'),
      fullBtn,
    ),
  );
  return navEl;
}
async function bootOffline(app) {
  state.offline = true;
  state.prefs = (await window.marquee.settings.get()) || {};
  applySubtitleStyle(state.prefs.subtitleStyle);
  mainEl = h('main', { class: 'main', id: 'main' });
  app.replaceChildren(buildOfflineNav(), mainEl);
  setupFullscreen();
  initOffline();
  window.addEventListener('hashchange', route);
  if (!location.hash) location.hash = '#/downloads';
  else route();
}
// The library sections. Rejects early, after 8 seconds, when the server doesn't answer and there
// are downloads to show instead.
async function connect() {
  const sections = state.plex.sections();
  if (!canSave()) return sections;
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(async () => {
      if ((await loadOffline().catch(() => [])).length) reject(new Error('The Plex server did not answer.'));
    }, 8000);
  });
  try {
    return await Promise.race([sections, late]);
  } finally {
    clearTimeout(timer);
  }
}

function setNavOpen(open) {
  document.body.classList.toggle('nav-open', open);
  navEl?.querySelector('.navmenu')?.setAttribute('aria-expanded', String(open));
}

// Full screen for the whole app, like macOS: the window buttons and the navigation bar hide, and the
// bar slides back while the pointer is at the top edge or a control in it has focus.
const fullBtn = h(
  'a',
  {
    class: 'iconlink',
    href: '#',
    role: 'button',
    'aria-label': 'Full screen',
    title: 'Full screen (F11)',
    onClick: (e) => {
      e.preventDefault();
      window.marquee.fullscreen();
    },
  },
  svg('full', 18),
);
function setupFullscreen() {
  const body = document.body;
  const bar = navEl.querySelector('.navbar');
  let hideTimer = null;
  const show = () => {
    clearTimeout(hideTimer);
    body.classList.add('nav-reveal');
  };
  const hideSoon = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (bar.matches(':hover') || bar.contains(document.activeElement)) return;
      body.classList.remove('nav-reveal');
    }, 500);
  };
  window.marquee.onFullscreen((on) => {
    body.classList.toggle('fullscreen', on);
    body.classList.remove('nav-reveal');
    fullBtn.replaceChildren(svg(on ? 'exitfull' : 'full', 18));
    fullBtn.title = on ? 'Exit full screen (F11)' : 'Full screen (F11)';
    fullBtn.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
  });
  document.addEventListener('mousemove', (e) => {
    if (!body.classList.contains('fullscreen')) return;
    if (e.clientY <= 4) show();
    else if (body.classList.contains('nav-reveal')) {
      if (e.clientY > bar.getBoundingClientRect().bottom + 24) hideSoon();
      else clearTimeout(hideTimer);
    }
  });
  navEl.addEventListener('focusin', () => body.classList.contains('fullscreen') && show());
  navEl.addEventListener('focusout', hideSoon);
}
function updateNav(hashPath) {
  setNavOpen(false);
  navEl?.querySelectorAll('[data-route]').forEach((a) => a.classList.toggle('active', a.dataset.route === hashPath));
}

// The TV app calls this when it comes back to the front (MainActivity.onResume). After 30 minutes
// away, someone else may be watching, so ask again; never in the middle of something playing.
window.__tvResumed = (awayMs) => {
  if (!window.marquee.tv || awayMs < 30 * 60 * 1000 || location.hash.startsWith('#/play')) return;
  sessionStorage.removeItem('marquee.picked');
  location.hash = '#/home';
  location.reload();
};

async function boot() {
  setAmbient(null);
  const app = document.getElementById('app');
  const status = await window.marquee.auth.status();
  if (!status.signedIn) {
    renderSignIn(app, () => location.reload(), status.error);
    return;
  }
  // The TV app asks who's watching when it opens, so each person's history and Home rows stay their own.
  if (window.marquee.tv && !sessionStorage.getItem('marquee.picked')) {
    const home = await window.marquee.home.users().catch(() => null);
    if (home?.users?.length > 1) await renderWhosWatching(app, home.users, home.current);
    sessionStorage.setItem('marquee.picked', '1');
  }
  state.server = status.server;
  state.version = status.version;
  state.plex = new Plex({ uri: status.server.uri, token: status.token, clientId: status.clientId, version: status.version });
  try {
    state.sections = await connect();
    state.audioSections = await state.plex.audioSections().catch(() => []);
    state.dvr = await state.plex.liveDvr().catch(() => null);
  } catch (e) {
    if (canSave() && (await loadOffline().catch(() => [])).length) return bootOffline(app);
    app.replaceChildren(h('main', { class: 'main' }, errorPanel(e)));
    return;
  }
  state.prefs = await window.marquee.settings.get();
  if (!state.prefs) {
    const hubs = await state.plex.hubs().catch(() => []);
    state.prefs = defaultPrefs(state.sections, hubs);
    await savePrefs();
  } else {
    // Rows generated before library names were cleaned up still carry the "V3" suffix.
    for (const r of state.prefs.rows || []) {
      if (!r.id.startsWith('custom-')) r.title = r.title.replace(/\s+V\d+\b/g, '');
    }
    // Settings saved before the featured genre filter existed.
    if (!state.prefs.featured) {
      state.prefs.featured = structuredClone(DEFAULT_FEATURED);
      await savePrefs();
    } else if (upgradeFeatured(state.prefs.featured)) {
      await savePrefs();
    }
    // Settings saved before the Coming up row existed get it once, after Continue watching.
    if (!state.prefs.upcomingRow) {
      const rows = (state.prefs.rows ||= []);
      if (!rows.some((r) => r.type === 'upcoming')) rows.splice(rows.findIndex((r) => r.type === 'continue') + 1, 0, UPCOMING_ROW());
      state.prefs.upcomingRow = true;
      await savePrefs();
    }
  }
  applySubtitleStyle(state.prefs.subtitleStyle);
  mainEl = h('main', { class: 'main', id: 'main' });
  app.replaceChildren(buildNav(), mainEl);
  setupFullscreen();
  initCompanion();
  initUpdates();
  initOffline({ sync: true });
  window.addEventListener('hashchange', route);
  if (!location.hash) location.hash = '#/home';
  else route();
}

boot();
