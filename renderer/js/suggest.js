// Suggestions under the navigation bar search box while you type. Up and Down move through them,
// Enter opens the selected one (or the full results page when none is selected), Escape closes.
import { h, svg, episodeCode } from './util.js';
import { state } from './app.js';

const MIN_CHARS = 2;
const DELAY_MS = 120;
const MAX_ROWS = 8;

export function attachSuggest(input, { onSubmit }) {
  const list = h('div', { class: 'suggest glass', id: 'search-suggest', role: 'listbox', hidden: true });
  document.body.append(list);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');

  const cache = new Map(); // query -> rows, so backspacing is instant
  let seq = 0;
  let timer = 0;
  let rows = [];
  let active = -1;
  let shownFor = '';

  const close = () => {
    clearTimeout(timer);
    seq++;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
    shownFor = '';
  };

  const place = () => {
    const r = input.closest('.search').getBoundingClientRect();
    const width = Math.max(r.width, 340);
    list.style.top = `${r.bottom + 8}px`;
    list.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
    list.style.width = `${width}px`;
  };

  const setActive = (i) => {
    active = i;
    [...list.children].forEach((el, n) => el.classList.toggle('active', n === i));
    const el = list.children[i];
    if (el) {
      input.setAttribute('aria-activedescendant', el.id);
      el.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };

  const go = (href) => {
    close();
    input.blur();
    location.hash = href;
  };

  const show = (q, items) => {
    rows = items.map((m) => ({ href: `#/item/${m.ratingKey}`, item: m }));
    rows.push({ href: `#/search?q=${encodeURIComponent(q)}`, all: true });
    list.replaceChildren(
      ...rows.map((row, i) =>
        h(
          'a',
          {
            class: row.all ? 'suggest-row all' : 'suggest-row',
            id: `suggest-${i}`,
            role: 'option',
            href: row.href,
            tabindex: '-1',
            onMousedown: (e) => e.preventDefault(), // keep focus in the box
            onMousemove: () => active !== i && setActive(i),
            onClick: (e) => {
              e.preventDefault();
              if (row.all) onSubmit(q);
              else go(row.href);
            },
          },
          row.all ? [svg('search', 16), h('span', { class: 'name' }, items.length ? `See all results for “${q}”` : `No quick matches. Search for “${q}”`)] : rowBody(row.item),
        ),
      ),
    );
    shownFor = q;
    active = -1;
    input.removeAttribute('aria-activedescendant');
    place();
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  const lookup = async (q) => {
    const mine = ++seq;
    let items = cache.get(q.toLowerCase());
    if (!items) {
      try {
        const hubs = await state.plex.search(q, 6);
        items = rank(hubs);
        cache.set(q.toLowerCase(), items);
        if (cache.size > 60) cache.delete(cache.keys().next().value);
      } catch (e) {
        console.warn(`Search suggestions failed: ${e.message}`);
        return;
      }
    }
    // Drop an answer that arrives after you typed more, left the box, or pressed Enter.
    if (mine !== seq || document.activeElement !== input || input.value.trim() !== q) return;
    show(q, items);
  };

  input.addEventListener('input', () => {
    const q = input.value.trim();
    clearTimeout(timer);
    if (q.length < MIN_CHARS) return close();
    if (cache.has(q.toLowerCase())) return lookup(q);
    seq++; // an older lookup still in flight must not show
    timer = setTimeout(() => lookup(q), DELAY_MS);
  });
  input.addEventListener('focus', () => {
    const q = input.value.trim();
    if (q.length >= MIN_CHARS && cache.has(q.toLowerCase())) lookup(q);
  });
  input.addEventListener('blur', () => setTimeout(() => document.activeElement !== input && close(), 0));
  input.addEventListener('keydown', (e) => {
    const open = !list.hidden && shownFor === input.value.trim();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!open) return;
      e.preventDefault();
      const n = rows.length;
      setActive(e.key === 'ArrowDown' ? (active + 1) % n : active <= 0 ? n - 1 : active - 1);
    } else if (e.key === 'Escape') {
      if (!list.hidden) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    } else if (e.key === 'Enter') {
      const row = open ? rows[active] : null;
      const q = input.value.trim();
      e.preventDefault();
      if (row && !row.all) go(row.href);
      else if (q) {
        close();
        onSubmit(q);
      }
    }
  });
  window.addEventListener('hashchange', close);
  window.addEventListener('resize', () => !list.hidden && place());
}

// Movies and shows first, in the server's order, then episodes, up to MAX_ROWS.
function rank(hubs) {
  const by = (t) => hubs.find((x) => x.type === t)?.Metadata || [];
  const titles = [...by('movie'), ...by('show')].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return [...titles, ...by('episode')].slice(0, MAX_ROWS);
}

function rowBody(m) {
  const { plex } = state;
  const thumb = m.type === 'episode' ? m.grandparentThumb || m.parentThumb || m.thumb : m.thumb;
  const kind = { movie: 'Movie', show: 'Show', episode: 'Episode' }[m.type] || '';
  const sub =
    m.type === 'episode'
      ? [m.grandparentTitle, episodeCode(m)].filter(Boolean).join(' · ')
      : [kind, m.year, m.type === 'show' && m.childCount ? `${m.childCount} season${m.childCount === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  return [
    h('span', { class: 'thumb' }, thumb ? h('img', { src: plex.img(thumb, 80, 120), alt: '', decoding: 'async' }) : null),
    h('span', { class: 'text' }, h('span', { class: 'name' }, m.title), h('span', { class: 'sub' }, m.type === 'episode' ? `${kind} · ${sub}` : sub)),
  ];
}
