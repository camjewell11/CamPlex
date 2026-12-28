// The page side of the offline library. The main process (offline.js in the app folder) owns the
// queue and the files; this file keeps a copy of the list and makes the buttons, menu items, and
// the dialog for several episodes.
import { h, svg, bytes, episodeCode } from './util.js';
import { state } from './app.js';
import { QUALITY } from './plex.js';
import { toast, showMenu, dialog } from './menu.js';
import { downloadItems } from './downloads.js';

// The web and TV versions can't write files.
export const canSave = () => !window.marquee.web && !!window.marquee.offline;

let info = { folder: '', entries: [], missing: false };
let entries = new Map(); // ratingKey -> entry
const listeners = new Set(); // called with the changed entry, or with null when the list changed

export const offlineInfo = () => info;
export const offlineEntry = (key) => entries.get(String(key));
export const offlineEntries = () => [...entries.values()];
export const fileUrl = (e, file) => `app://marquee/offline/${e.key}/${file}`;

export async function loadOffline() {
  info = await window.marquee.offline.list();
  entries = new Map(info.entries.map((e) => [e.key, e]));
  return info.entries;
}
export function onOffline(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
const tell = (e) => [...listeners].forEach((cb) => cb(e));

let started = false;
export function initOffline({ sync = false } = {}) {
  if (!canSave() || started) return;
  started = true;
  const reload = () => loadOffline().then(() => tell(null), (e) => console.error('offline', e));
  window.marquee.offline.onUpdate(({ entry }) => {
    if (!entry) return reload();
    const before = entries.get(entry.key);
    if (!before) return reload();
    entries.set(entry.key, entry);
    if (before.state !== entry.state) {
      if (entry.state === 'done') toast(`${entryTitle(entry)} is ready to watch offline`);
      if (entry.state === 'failed') toast(`${entryTitle(entry)} did not download. ${entry.note || ''}`, { error: true });
    }
    tell(entry);
  });
  reload().then(() => sync && entries.size && window.marquee.offline.sync().catch((e) => console.warn('offline sync', e)));
}

export function entryTitle(e) {
  return e.meta.type === 'episode' ? `${e.meta.grandparentTitle} ${episodeCode(e.meta)}` : e.meta.title;
}
export function entryStatus(e) {
  if (e.state === 'queued') return e.note || 'Waiting';
  if (e.state === 'converting') return `Converting on the server, ${Math.floor(e.percent)}%`;
  if (e.state === 'downloading') return e.total ? `Downloading, ${bytes(e.received) || '0 MB'} of ${bytes(e.total)}` : 'Downloading';
  if (e.state === 'failed') return e.note || 'Failed';
  return bytes(e.total);
}
export function entryPercent(e) {
  if (e.state === 'converting') return e.percent;
  if (e.state === 'downloading') return e.total ? (100 * e.received) / e.total : 0;
  return 0;
}

const failed = (e) => toast(e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), { error: true });

async function save(items, quality) {
  try {
    const r = await window.marquee.offline.add(items, quality);
    toast(r.added ? `Added ${r.added === 1 ? '1 title' : `${r.added} titles`} to your downloads` : 'Already in your downloads');
  } catch (e) {
    failed(e);
  }
}
export async function removeOffline(keys) {
  try {
    await window.marquee.offline.remove(keys);
  } catch (e) {
    failed(e);
  }
}

// ---------- menu items and buttons ----------
export function offlineItems(item, { divider = false } = {}) {
  if (!canSave()) return [];
  let out = [];
  if (item.type === 'show' || item.type === 'season') out = [{ label: 'Download episodes', icon: 'download', run: () => episodesDialog(item) }];
  else if (item.type === 'movie' || item.type === 'episode') {
    const e = offlineEntry(item.ratingKey);
    if (!e) {
      const one = [{ key: String(item.ratingKey), mediaIndex: item.mediaIndex || 0 }];
      out = [
        { label: 'Save for offline, 1080p', icon: 'download', run: () => save(one, '1080') },
        { label: 'Save for offline, 720p', icon: 'download', run: () => save(one, '720') },
      ];
    } else {
      out = [
        e.state === 'done' ? { label: 'Play the offline copy', icon: 'play', run: () => (location.hash = `#/offline/${e.key}`) } : null,
        e.state === 'failed' ? { label: 'Try the download again', icon: 'refresh', run: () => window.marquee.offline.retry(e.key).catch(failed) } : null,
        { label: e.state === 'done' ? 'Remove the offline copy' : 'Cancel the offline copy', icon: 'trash', run: () => removeOffline([e.key]) },
      ];
    }
  }
  return divider && out.length ? ['-', ...out] : out;
}

// The Download button on a movie, episode, or show page.
export function downloadButton(item) {
  if (!canSave() || !['movie', 'episode', 'show'].includes(item.type)) return null;
  if (item.type === 'show') return h('button', { class: 'button glass', onclick: () => episodesDialog(item) }, svg('download', 16), 'Download');
  const text = h('span', {}, 'Download');
  const icon = h('span', { class: 'btn-icon' }, svg('download', 16));
  const btn = h('button', { class: 'button glass', 'aria-haspopup': 'menu' }, icon, text);
  btn.addEventListener('click', () => {
    const files = downloadItems(item);
    showMenu(btn, [...offlineItems(item), files.length ? '-' : null, ...files], { label: 'Download' });
  });
  const draw = () => {
    const e = offlineEntry(item.ratingKey);
    const label = !e ? 'Download' : e.state === 'done' ? 'Downloaded' : e.state === 'failed' ? 'Download failed' : e.state === 'queued' ? 'Download waiting' : `${e.state === 'converting' ? 'Converting' : 'Downloading'} ${Math.floor(entryPercent(e))}%`;
    if (text.textContent !== label) text.textContent = label;
    icon.replaceChildren(svg(e?.state === 'done' ? 'check' : 'download', 16));
  };
  draw();
  let shown = false;
  const stop = onOffline((e) => {
    if (btn.isConnected) shown = true;
    else if (shown) return stop();
    if (!e || e.key === String(item.ratingKey)) draw();
  });
  // Pages that close before any update arrives still give up their listener.
  window.addEventListener('hashchange', () => setTimeout(() => btn.isConnected || stop(), 3000), { once: true });
  return btn;
}

// ---------- several episodes ----------
// Sizes are upper limits, from the highest bitrate that Plex may use at that quality.
const limitBytes = (list, quality) => list.reduce((n, ep) => n + ((ep.duration || 0) / 1000) * (QUALITY[quality].bitrate * 125), 0);

export async function episodesDialog(item, show = null) {
  let all;
  try {
    all = (await state.plex.get(`/library/metadata/${item.ratingKey}/${item.type === 'show' ? 'allLeaves' : 'children'}`)).Metadata || [];
  } catch (e) {
    return failed(e);
  }
  // A whole show leaves out the specials, unless it has nothing else.
  let specials = 0;
  if (item.type === 'show') {
    const regular = all.filter((ep) => ep.parentIndex !== 0);
    if (regular.length) {
      specials = all.length - regular.length;
      all = regular;
    }
  }
  const fresh = all.filter((ep) => !['queued', 'converting', 'downloading', 'done'].includes(offlineEntry(ep.ratingKey)?.state));
  const unwatched = fresh.filter((ep) => !ep.viewCount);
  if (!fresh.length) return toast(all.length ? 'Every episode is already in your downloads' : 'There are no episodes to download');
  let scope = unwatched.length ? unwatched : fresh;
  let quality = '1080';
  const line = h('p', { class: 'muted', 'aria-live': 'polite' });
  const n = (x) => `${x} episode${x === 1 ? '' : 's'}`;
  const draw = () => {
    const size = limitBytes(scope, quality);
    const free = offlineInfo().free;
    line.replaceChildren(`${n(scope.length)}, at most ${bytes(size)}.${free ? ` The drive has ${bytes(free)} free.` : ''}`);
    line.classList.toggle('warn', !!free && size > free);
  };
  const radio = (name, label, checked, disabled, pick) =>
    h('label', { class: 'choice' }, h('input', { type: 'radio', name, checked, disabled, onchange: () => (pick(), draw()) }), h('span', {}, label));
  const already = all.length - fresh.length;
  const season = item.type === 'season' ? (item.index === 0 ? 'specials' : `season ${item.index}`) : '';
  const name = item.type === 'show' ? item.title : `${show?.title || item.parentTitle || ''} ${season}`.trim();
  const body = h(
    'div',
    { class: 'episodes-dialog' },
    h('fieldset', {}, h('legend', {}, 'Episodes'), radio('dl-scope', `Unwatched (${unwatched.length})`, scope === unwatched, !unwatched.length, () => (scope = unwatched)), radio('dl-scope', `All (${fresh.length})`, scope !== unwatched, false, () => (scope = fresh))),
    h('fieldset', {}, h('legend', {}, 'Quality'), radio('dl-quality', '1080p', true, false, () => (quality = '1080')), radio('dl-quality', '720p, smaller files', false, false, () => (quality = '720'))),
    line,
    already ? h('p', { class: 'muted' }, `${n(already)} already in your downloads.`) : null,
    specials ? h('p', { class: 'muted' }, 'Specials are not included. To get them, select Specials on the show page, and then select Download season.') : null,
  );
  draw();
  dialog(`Download ${name}`, body, [{ label: 'Download', primary: true, run: () => save(scope.map((ep) => ({ key: String(ep.ratingKey) })), quality) }]);
}

// ---------- settings ----------
export function offlinePanel() {
  if (!canSave()) return null;
  const where = h('small', { class: 'path' }, 'Loading');
  const reset = h('button', { class: 'button glass small', hidden: true, onclick: () => change(true) }, 'Use the default folder');
  const move = h('button', { class: 'button glass small', onclick: () => change(false) }, 'Change folder');
  const draw = async () => {
    await loadOffline().catch(() => {});
    where.textContent = info.missing ? `${info.folder} (not available)` : info.folder;
    reset.hidden = !info.custom;
  };
  const change = async (toDefault) => {
    move.disabled = reset.disabled = true;
    try {
      if (await window.marquee.offline.folder(toDefault)) toast('Changed the downloads folder');
    } catch (e) {
      failed(e);
    }
    move.disabled = reset.disabled = false;
    draw();
  };
  draw();
  return h(
    'section',
    { class: 'panel glass' },
    h('h2', {}, 'Downloads'),
    h('div', { class: 'setting' }, h('span', {}, h('strong', {}, 'Folder for offline copies'), where, h('small', {}, 'Your current downloads move to the new folder.'))),
    h('div', { class: 'actions' }, move, reset, h('a', { class: 'button glass small', href: '#/downloads' }, 'Open downloads')),
  );
}
