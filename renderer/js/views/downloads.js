// The Downloads page: the queue, saved movies, and saved episodes by show. It uses only what the
// main process stored, so it works without the server.
import { h, svg, duration, bytes, episodeCode } from '../util.js';
import { state } from '../app.js';
import { showMenu, dialog, toast } from '../menu.js';
import { setAmbient } from '../ambient.js';
import { loadOffline, offlineInfo, offlineEntries, onOffline, fileUrl, entryTitle, entryStatus, entryPercent, removeOffline } from '../offline.js';

export async function renderDownloads(main) {
  setAmbient(null);
  await loadOffline();
  const page = h('div', { class: 'page offline-page' });
  let rows = new Map();
  const draw = () => {
    rows = new Map();
    page.replaceChildren(...build(rows).filter(Boolean));
  };
  draw();
  main.append(page);
  return onOffline((e) => {
    const row = e && rows.get(e.key);
    // Progress changes only the row's text and bar, so the focus and the scroll position stay.
    if (row && row.state === e.state) row.update(e);
    else {
      const y = window.scrollY;
      draw();
      window.scrollTo(0, y);
    }
  });
}

const order = (a, b) => (a.meta.parentIndex ?? 0) - (b.meta.parentIndex ?? 0) || (a.meta.index ?? 0) - (b.meta.index ?? 0);

function build(rows) {
  const info = offlineInfo();
  const all = offlineEntries();
  const done = all.filter((e) => e.state === 'done');
  const busy = all.filter((e) => e.state !== 'done').sort((a, b) => (a.state === 'queued' || a.state === 'failed' ? 1 : 0) - (b.state === 'queued' || b.state === 'failed' ? 1 : 0));
  const watched = done.filter((e) => e.watched && !e.offset);
  const size = done.reduce((n, e) => n + e.total, 0);
  const make = (e) => {
    const r = entryRow(e);
    rows.set(e.key, r);
    return r.el;
  };
  const head = h(
    'header',
    { class: 'page-head' },
    h('h1', {}, 'Downloads'),
    done.length ? h('span', { class: 'muted' }, `${done.length} title${done.length === 1 ? '' : 's'}, ${bytes(size)}${info.free ? `. ${bytes(info.free)} free` : ''}`) : null,
    h(
      'div',
      { class: 'actions' },
      watched.length ? h('button', { class: 'button glass small', onclick: () => confirmRemove(watched, `Remove ${watched.length} watched download${watched.length === 1 ? '' : 's'}`) }, svg('trash', 14), 'Remove watched') : null,
      all.length ? h('button', { class: 'button glass small', onclick: () => window.marquee.offline.showFolder() }, svg('folder', 14), 'Show folder') : null,
    ),
  );
  if (info.missing) return [head, h('div', { class: 'notice glass' }, h('h2', {}, 'The downloads folder is not available'), h('p', {}, info.folder), h('p', { class: 'muted' }, 'Connect the drive, and then open this page again. To use another folder, open Settings.'))];
  if (info.moving) return [head, h('div', { class: 'notice glass' }, h('h2', {}, 'Moving your downloads'), h('p', { class: 'muted' }, 'Keep Marquee open until the move finishes.'))];
  if (!all.length) return [head, h('div', { class: 'notice glass' }, h('h2', {}, 'No downloads yet'), h('p', { class: 'muted' }, 'To watch without a connection, select Download on a movie, episode, or show page.'))];

  const movies = done.filter((e) => e.meta.type === 'movie').sort((a, b) => a.meta.title.localeCompare(b.meta.title));
  const shows = new Map();
  for (const e of done.filter((x) => x.meta.type === 'episode')) {
    if (!shows.has(e.meta.grandparentRatingKey)) shows.set(e.meta.grandparentRatingKey, []);
    shows.get(e.meta.grandparentRatingKey).push(e);
  }
  const section = (title, list, extra) => h('section', { class: 'offline-group' }, h('header', {}, extra, h('h2', {}, title)), h('div', { class: 'episodes' }, list.map(make)));
  return [
    head,
    busy.length ? section('In progress', busy) : null,
    movies.length ? section('Movies', movies) : null,
    ...[...shows.values()]
      .sort((a, b) => a[0].meta.grandparentTitle.localeCompare(b[0].meta.grandparentTitle))
      .map((eps) => section(eps[0].meta.grandparentTitle, eps.sort(order), h('img', { class: 'offline-poster', src: fileUrl(eps[0], 'poster.jpg'), alt: '' }))),
  ];
}

function confirmRemove(list, title) {
  dialog(title, h('p', {}, 'The files are deleted from this computer. The titles stay on the Plex server.'), [{ label: 'Remove', primary: true, run: () => removeOffline(list.map((e) => e.key)) }]);
}

function entryRow(entry) {
  let e = entry;
  const m = e.meta;
  const ready = e.state === 'done';
  const episode = m.type === 'episode';
  const status = h('span', {}, '');
  const bar = h('span', {});
  const update = (next) => {
    e = next;
    status.textContent = entryStatus(e);
    bar.style.width = `${ready ? (e.offset && m.duration ? (100 * e.offset) / m.duration : 0) : entryPercent(e)}%`;
    bar.parentElement?.toggleAttribute('hidden', !parseFloat(bar.style.width));
  };
  const mark = (watched) => window.marquee.offline.mark(e.key, watched).catch((err) => toast(err.message, { error: true }));
  const menu = (at) =>
    showMenu(
      at,
      [
        ready ? { label: e.offset ? 'Resume' : 'Play', icon: 'play', run: () => (location.hash = `#/offline/${e.key}`) } : null,
        ready && e.offset ? { label: 'Play from start', icon: 'reset', run: () => (location.hash = `#/offline/${e.key}?start=1`) } : null,
        ready && (!e.watched || e.offset) ? { label: 'Mark watched', icon: 'check', run: () => mark(true) } : null,
        ready && (e.watched || e.offset) ? { label: 'Mark unwatched', icon: 'reset', run: () => mark(false) } : null,
        e.state === 'failed' ? { label: 'Try again', icon: 'refresh', run: () => window.marquee.offline.retry(e.key) } : null,
        state.offline ? null : { label: episode ? 'Episode details' : 'Movie details', icon: 'info', run: () => (location.hash = `#/item/${e.key}`) },
        '-',
        ready ? { label: 'Remove download', icon: 'trash', run: () => confirmRemove([e], `Remove ${entryTitle(e)}`) } : { label: 'Cancel download', icon: 'close', run: () => removeOffline([e.key]) },
      ],
      { label: `Actions for ${entryTitle(e)}` },
    );
  const picture = h('img', { src: fileUrl(e, episode ? 'thumb.jpg' : 'art.jpg'), alt: '', loading: 'lazy', onerror: (ev) => ev.currentTarget.remove() });
  const heading = episode ? (ready ? m.title : `${entryTitle(e)} ${m.title}`) : m.title;
  const el = h(
    ready ? 'a' : 'div',
    {
      class: `episode ${ready && e.watched ? 'seen' : ''} ${e.state}`,
      href: ready ? `#/offline/${e.key}` : null,
      'data-key': e.key,
      oncontextmenu: (ev) => {
        ev.preventDefault();
        menu(ev);
      },
    },
    h('div', { class: 'thumb' }, picture, ready ? h('span', { class: 'playhint glass' }, svg('play', 16)) : null, h('div', { class: 'progress' }, bar)),
    h(
      'div',
      { class: 'ep-text' },
      h('h3', {}, episode && ready ? h('span', { class: 'num offline-num' }, episodeCode(m)) : null, heading, ready && e.watched ? h('span', { class: 'seen-mark', title: 'Watched' }, svg('check', 14)) : null),
      h(
        'div',
        { class: 'facts small' },
        [m.type === 'movie' ? m.year : null, m.contentRating, duration(m.duration), `${e.quality}p`].filter(Boolean).map((f) => h('span', {}, String(f))),
        status,
        ready && e.offset ? h('span', {}, `Resume at ${Math.floor(e.offset / 60000)} min`) : null,
        ready && e.burned ? h('span', { title: 'The selected subtitles are part of the picture.' }, 'Subtitles included') : null,
        ready && e.pending ? h('span', {}, 'Not yet synced to Plex') : null,
      ),
      ready && m.summary ? h('p', {}, m.summary) : null,
    ),
    h(
      'button',
      {
        class: 'ep-more',
        'aria-label': `More actions for ${entryTitle(e)}`,
        title: 'More',
        onclick: (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          menu(ev.currentTarget);
        },
      },
      svg('more', 18),
    ),
  );
  update(e);
  return { el, update, state: e.state };
}
