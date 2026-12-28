// Settings: server, playback, look, and the Home rows editor.
import { offlinePanel } from '../offline.js';
import { h, svg } from '../util.js';
import { state, savePrefs, defaultPrefs, DEFAULT_FEATURED } from '../app.js';
import { QUALITY } from '../plex.js';
import { setAmbient } from '../ambient.js';
import { dialog, toast } from '../menu.js';
import { SUB_SIZES, SUB_COLORS, SUB_BACKS, SUB_POSITIONS, SUB_WIDTHS, DEFAULT_SUB_STYLE, applySubtitleStyle } from '../substyle.js';
import { SORTS } from './library.js';
import { WATCHING_DAYS, featuredCandidates } from './home.js';
import { updatesPanel } from '../updates.js';
import { seerrBase } from '../seerr.js';

export async function renderSettings(main) {
  const { prefs, server, sections, plex } = state;
  setAmbient(null);

  const toggle = (key, label, help) => {
    const input = h('input', { type: 'checkbox', checked: !!prefs[key] });
    input.addEventListener('change', () => {
      prefs[key] = input.checked;
      savePrefs();
    });
    return h('label', { class: 'setting' }, input, h('span', {}, h('strong', {}, label), h('small', {}, help)));
  };

  const quality = h('select', { 'aria-label': 'Default quality' }, Object.entries(QUALITY).map(([k, q]) => h('option', { value: k, selected: prefs.quality === k }, q.label)));
  quality.addEventListener('change', () => {
    prefs.quality = quality.value;
    savePrefs();
  });

  // "Are you still watching?" after this many episodes start on their own in a row. 0 turns it off.
  const still = h('select', { 'aria-label': 'Ask if you are still watching' }, [0, 2, 3, 4, 5, 8].map((n) => h('option', { value: n, selected: (prefs.stillWatching ?? 3) === n }, n ? `After ${n} episodes` : 'Never')));
  still.addEventListener('change', () => {
    prefs.stillWatching = Number(still.value);
    savePrefs();
  });

  const signOut = h('button', { class: 'button glass' }, 'Sign out');
  signOut.addEventListener('click', async () => {
    await window.marquee.auth.signOut();
    location.hash = '';
    location.reload();
  });

  const rowsList = h('ol', { class: 'row-editor' });
  function drawRows(focusIndex, focusDir) {
    rowsList.replaceChildren(
      ...prefs.rows.map((r, i) => {
        const vis = h('input', { type: 'checkbox', checked: r.visible, 'aria-label': `Show ${r.title}` });
        vis.addEventListener('change', () => {
          r.visible = vis.checked;
          vis.closest('li').classList.toggle('off', !r.visible);
          savePrefs();
        });
        const move = (d) => {
          const j = i + d;
          if (j < 0 || j >= prefs.rows.length) return;
          [prefs.rows[i], prefs.rows[j]] = [prefs.rows[j], prefs.rows[i]];
          savePrefs();
          drawRows(j, d < 0 ? 'up' : 'down');
        };
        const remove = () => {
          prefs.rows.splice(i, 1);
          savePrefs();
          drawRows();
        };
        return h(
          'li',
          { class: r.visible ? '' : 'off' },
          h('label', { class: 'row-name' }, vis, h('span', {}, h('strong', {}, r.title), h('small', {}, describeRow(r)))),
          h('button', { class: 'ctl', 'data-dir': 'up', 'aria-label': `Move ${r.title} up`, disabled: i === 0, onclick: () => move(-1) }, svg('up', 18)),
          h('button', { class: 'ctl', 'data-dir': 'down', 'aria-label': `Move ${r.title} down`, disabled: i === prefs.rows.length - 1, onclick: () => move(1) }, svg('down', 18)),
          r.id.startsWith('custom-') ? h('button', { class: 'ctl', 'aria-label': `Delete ${r.title}`, onclick: remove }, svg('trash', 18)) : h('span', { class: 'ctl-gap' }),
        );
      }),
    );
    if (focusIndex !== undefined) rowsList.children[focusIndex]?.querySelector(`[data-dir="${focusDir}"]:not([disabled])`)?.focus();
  }
  drawRows();

  const restore = h('button', { class: 'button glass' }, 'Restore default rows');
  restore.addEventListener('click', async () => {
    const hubs = await plex.hubs().catch(() => []);
    prefs.rows = defaultPrefs(sections, hubs).rows;
    await savePrefs();
    drawRows();
  });

  main.append(
    h(
      'div',
      { class: 'page settings' },
      h('header', { class: 'page-head' }, h('h1', {}, 'Settings')),
      h(
        'div',
        { class: 'settings-grid' },
        h(
          'section',
          { class: 'panel glass' },
          h('h2', {}, 'Server'),
          h('dl', { class: 'specs' }, h('dt', {}, 'Name'), h('dd', {}, server.name), h('dt', {}, 'Address'), h('dd', {}, server.uri)),
          seerrSetting(),
          h('div', { class: 'actions' }, signOut),
        ),
        homePanel(),
        h(
          'section',
          { class: 'panel glass' },
          h('h2', {}, 'Playback'),
          h(
            'label',
            { class: 'setting select' },
            h('span', {}, h('strong', {}, 'Default quality'), h('small', {}, 'Original copies the video when this computer can decode it. Lower settings make Plex convert the video.')),
            quality,
          ),
          toggle('autoplayNext', 'Play the next episode', 'When an episode ends, the next one starts. The credits play unless you skip them.'),
          h(
            'label',
            { class: 'setting select' },
            h('span', {}, h('strong', {}, 'Ask if you are still watching'), h('small', {}, 'Stops autoplay after this many episodes in a row with no key press, click, or scroll.')),
            still,
          ),
          toggle('fullscreenPlayer', 'Play in full screen', 'The player opens in full screen and leaves it when you stop or go back. Esc or F leaves it at any time.'),
          toggle('themeMusic', 'Theme music', 'Plays a show or movie theme quietly on its page.'),
          window.marquee.web ? null : castToggle(),
        ),
        subtitlePanel(),
        h(
          'section',
          { class: 'panel glass' },
          h('h2', {}, 'Look'),
          toggle('ambientOnHover', 'Light follows the pointer', 'The window background takes the colors of the title you point at.'),
        ),
        offlinePanel(),
        updatesPanel(),
      ),
      featuredPanel(),
      h(
        'section',
        { class: 'panel glass rows-panel' },
        h('h2', {}, 'Home rows'),
        h('p', { class: 'muted' }, 'Turn rows on or off and change their order. You can delete rows that you added.'),
        rowsList,
        h('div', { class: 'actions' }, restore),
        h('h3', {}, 'Add a row'),
        addRowForm(() => drawRows()),
      ),
    ),
  );
}

// Plex Companion: other Plex apps on this network can find this player and control it. Windows
// might ask whether Marquee can use the network the first time this turns on.
// Seerr (requests and issues). An empty address hides Request more episodes and Report an issue.
function seerrSetting() {
  const input = h('input', { type: 'url', class: 'text-input', value: seerrBase() ?? '', placeholder: 'https://requests.example.com', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Seerr address' });
  input.addEventListener('change', () => {
    const v = input.value.trim().replace(/\/+$/, '');
    if (v && !/^https:\/\/[^\s/]+/.test(v)) {
      toast('The Seerr address must start with https://.', { error: true });
      return;
    }
    state.prefs.seerrUrl = v;
    savePrefs();
    toast(v ? 'Seerr address saved.' : 'Seerr links turned off.');
  });
  return h(
    'label',
    { class: 'setting select' },
    h('span', {}, h('strong', {}, 'Seerr address'), h('small', {}, 'Used for Request more episodes and Report an issue. Leave it empty to hide them.')),
    input,
  );
}

function castToggle() {
  const { prefs } = state;
  const input = h('input', { type: 'checkbox', checked: !!prefs.companion });
  const note = h('small', {}, 'Other Plex apps on this network can find Marquee, start titles on it, and control playback.');
  input.addEventListener('change', async () => {
    input.disabled = true;
    const r = await window.marquee.companion.enable(input.checked).catch((e) => ({ on: false, error: e.message }));
    input.disabled = false;
    if (r.error) toast(`Casting did not start: ${r.error}`, { error: true });
    input.checked = !!r.on;
    prefs.companion = !!r.on;
    savePrefs();
  });
  return h('label', { class: 'setting' }, input, h('span', {}, h('strong', {}, 'Allow casting to Marquee'), note));
}

// Subtitle look: size, color, and background, with a preview. Applies to subtitles the app draws;
// Plex draws burned-in subtitles in its own style.
// Plex Home: the users on this Plex account. Switching changes whose watch history, ratings,
// watchlist, and library access the app uses. A protected user needs their PIN.
function homePanel() {
  const list = h('ul', { class: 'home-users' }, h('li', { class: 'muted' }, 'Loading'));
  const panel = h('section', { class: 'panel glass' }, h('h2', {}, 'Plex Home'), list);
  window.marquee.home
    .users()
    .then(({ users, current }) => {
      if (users.length < 2) return panel.remove();
      list.replaceChildren(
        ...users.map((u) => {
          const me = u.uuid === current;
          return h(
            'li',
            { class: me ? 'current' : '' },
            u.thumb ? h('img', { src: u.thumb, alt: '', class: 'avatar' }) : h('span', { class: 'avatar' }),
            h('span', { class: 'who' }, h('strong', {}, u.title), h('small', {}, [u.admin ? 'Administrator' : u.restricted ? 'Managed user' : 'Home user', u.protected ? 'PIN' : null].filter(Boolean).join(', '))),
            me ? h('span', { class: 'muted small' }, 'Signed in') : h('button', { class: 'button glass', onclick: () => switchUser(u) }, 'Switch'),
          );
        }),
      );
    })
    .catch((e) => list.replaceChildren(h('li', { class: 'muted' }, `Plex Home users could not load: ${e.message}`)));
  return panel;
}

async function switchUser(u) {
  const go = async (pin) => {
    try {
      await window.marquee.home.switchTo(u.uuid, pin);
      location.hash = '#/home';
      location.reload();
      return true;
    } catch (e) {
      toast(String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), { error: true });
      return false;
    }
  };
  if (!u.protected) return go();
  const pin = h('input', { type: 'password', inputmode: 'numeric', maxlength: 4, autocomplete: 'off', 'aria-label': 'PIN', class: 'pin-input' });
  dialog(`Switch to ${u.title}`, [h('p', {}, `Enter the PIN for ${u.title}.`), pin], [{ label: 'Cancel' }, { label: 'Switch', primary: true, run: async () => (await go(pin.value)) || false }]);
  setTimeout(() => pin.focus());
}

function subtitlePanel() {
  const { prefs } = state;
  prefs.subtitleStyle = { ...DEFAULT_SUB_STYLE, ...(prefs.subtitleStyle || {}) };
  const st = prefs.subtitleStyle;
  const sample = h('span', { class: 'sub-sample' }, 'The quick brown fox jumps over the lazy dog.');
  const paint = () => {
    sample.style.fontSize = `${18 * SUB_SIZES[st.size][1]}px`;
    sample.style.color = SUB_COLORS[st.color][1];
    sample.style.background = SUB_BACKS[st.background][1];
    sample.style.textShadow = SUB_BACKS[st.background][2];
  };
  const pick = (key, label, table) => {
    const sel = h('select', { 'aria-label': label }, Object.entries(table).map(([k, v]) => h('option', { value: k, selected: st[key] === k }, v[0])));
    sel.addEventListener('change', () => {
      st[key] = sel.value;
      applySubtitleStyle(st);
      paint();
      savePrefs();
    });
    return h('label', { class: 'setting select' }, h('span', {}, h('strong', {}, label)), sel);
  };
  paint();
  return h(
    'section',
    { class: 'panel glass' },
    h('h2', {}, 'Subtitles'),
    pick('size', 'Size', SUB_SIZES),
    pick('color', 'Color', SUB_COLORS),
    pick('background', 'Background', SUB_BACKS),
    pick('position', 'Position', SUB_POSITIONS),
    pick('width', 'Width', SUB_WIDTHS),
    h('div', { class: 'sub-preview' }, sample),
    h('p', { class: 'muted' }, 'Wide joins the short lines in a subtitle file into one line, which wraps only when it does not fit across the video. These settings apply to text subtitles that Marquee shows, and you can also change size, position, and width in the player. Plex draws other subtitles into the video in its own style.'),
  );
}

// Genre lists for the featured carousel. A genre can be in one list at most, so choosing it in one
// list removes it from the other. Below them, shows the user is watching that the genres hide, each
// with a checkbox to feature it anyway.
function featuredPanel() {
  const { plex, sections, prefs } = state;
  const f = prefs.featured;
  const include = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show titles with any of these genres' });
  const exclude = h('div', { class: 'chips exclude', role: 'group', 'aria-label': 'Never show titles with these genres' });
  const hidden = h('ul', { class: 'hidden-shows' });
  let names = [];
  f.alwaysShow ||= [];

  let hiddenTimer;
  let hiddenRun = 0;
  function drawHidden() {
    clearTimeout(hiddenTimer);
    hiddenTimer = setTimeout(async () => {
      const run = ++hiddenRun;
      const shows = sections.filter((s) => s.type === 'show');
      const lists = await Promise.all(
        shows.map(async (s) => {
          const [all, kept] = await Promise.all([featuredCandidates(s, { genres: false }), featuredCandidates(s)]);
          const keep = new Set(kept.map((i) => i.ratingKey));
          return all.filter((i) => !keep.has(i.ratingKey) || f.alwaysShow.includes(i.ratingKey));
        }),
      ).catch(() => []);
      if (run !== hiddenRun) return;
      const items = lists.flat();
      hidden.replaceChildren(
        ...(items.length
          ? items.map((it) => {
              const box = h('input', { type: 'checkbox', checked: f.alwaysShow.includes(it.ratingKey) });
              box.addEventListener('change', () => {
                f.alwaysShow = box.checked ? [...new Set([...f.alwaysShow, it.ratingKey])] : f.alwaysShow.filter((k) => k !== it.ratingKey);
                savePrefs();
              });
              const genres = (it.Genre || []).map((g) => g.tag).join(', ');
              return h('li', {}, h('label', { class: 'setting' }, box, h('span', {}, h('strong', {}, it.title), h('small', {}, genres ? `Feature anyway (${genres})` : 'Feature anyway'))));
            })
          : [h('li', { class: 'muted' }, 'The genres hide none of the shows you are watching.')]),
      );
    }, 300);
  }

  function draw() {
    const chips = (list, other) =>
      names.map((name) => {
        const on = f[list].includes(name);
        return h(
          'button',
          {
            class: 'button chip',
            type: 'button',
            'aria-pressed': String(on),
            onclick: () => {
              f[list] = on ? f[list].filter((n) => n !== name) : [...f[list], name].sort();
              f[other] = f[other].filter((n) => n !== name);
              savePrefs();
              draw();
              drawHidden();
              (list === 'include' ? include : exclude).querySelector(`[data-name="${CSS.escape(name)}"]`)?.focus();
            },
            'data-name': name,
          },
          name,
        );
      });
    include.replaceChildren(...chips('include', 'exclude'));
    exclude.replaceChildren(...chips('exclude', 'include'));
  }

  Promise.all(sections.map((s) => plex.genres(s.key).catch(() => []))).then((lists) => {
    names = [...new Set([...lists.flat().map((g) => g.title), ...f.include, ...f.exclude])].sort((a, b) => a.localeCompare(b));
    draw();
  });
  drawHidden();

  const reset = h('button', { class: 'button glass', type: 'button' }, 'Restore default genres');
  reset.addEventListener('click', async () => {
    const { include, exclude } = structuredClone(DEFAULT_FEATURED);
    Object.assign(f, { include, exclude, rev: DEFAULT_FEATURED.rev });
    await savePrefs();
    draw();
    drawHidden();
  });

  return h(
    'section',
    { class: 'panel glass featured-panel' },
    h('h2', {}, 'Featured on Home'),
    h(
      'p',
      { class: 'muted' },
      `The carousel shows unwatched movies, newest first, and shows with an episode watched in the last ${WATCHING_DAYS} days. A title appears only when it has at least one genre from the first list and none from the second.`,
    ),
    h('h3', {}, 'Show titles with any of these genres'),
    include,
    h('h3', {}, 'Never show titles with these genres'),
    exclude,
    h('div', { class: 'actions' }, reset),
    h('h3', {}, 'Shows you are watching that these genres hide'),
    hidden,
  );
}

function describeRow(r) {
  const { sections } = state;
  if (r.type === 'continue') return 'Titles you started';
  if (r.type === 'hub') return 'Collection from Plex';
  if (r.type === 'upcoming') return 'Next air dates of shows you watched this year';
  const sec = sections.find((s) => s.key === String(r.section));
  const sort = SORTS[sec?.type || 'movie'].find(([v]) => v === r.sort)?.[1] || r.sort;
  return [sec?.title, sort, r.unwatched ? 'unwatched only' : null, r.genreTitle, r.decade ? `${r.decade}s` : null].filter(Boolean).join(', ');
}

function addRowForm(onAdded) {
  const { sections, plex, prefs } = state;
  const title = h('input', { type: 'text', placeholder: 'Row title', required: true, maxlength: 60 });
  const lib = h('select', {}, sections.map((s) => h('option', { value: s.key }, s.title)));
  const sort = h('select');
  const genre = h('select');
  const decade = h('select');
  const unwatched = h('input', { type: 'checkbox' });
  const msg = h('p', { class: 'muted', role: 'status' });

  async function fillOptions() {
    const sec = sections.find((s) => s.key === lib.value);
    if (!sec) return;
    sort.replaceChildren(...SORTS[sec.type].map(([v, l]) => h('option', { value: v }, l)));
    genre.replaceChildren(h('option', { value: '' }, 'Any genre'));
    decade.replaceChildren(h('option', { value: '' }, 'Any decade'));
    const [gs, ds] = await Promise.all([plex.genres(sec.key).catch(() => []), plex.decades(sec.key).catch(() => [])]);
    genre.append(...gs.map((g) => h('option', { value: g.key }, g.title)));
    decade.append(...ds.map((d) => h('option', { value: d.key }, d.title)));
  }
  lib.addEventListener('change', fillOptions);
  fillOptions();

  const form = h(
    'form',
    { class: 'add-row' },
    h('label', {}, h('span', {}, 'Title'), title),
    h('label', {}, h('span', {}, 'Library'), lib),
    h('label', {}, h('span', {}, 'Sort'), sort),
    h('label', {}, h('span', {}, 'Genre'), genre),
    h('label', {}, h('span', {}, 'Decade'), decade),
    h('label', { class: 'toggle' }, unwatched, h('span', {}, 'Unwatched only')),
    h('button', { class: 'button primary', type: 'submit' }, 'Add row'),
    msg,
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = title.value.trim();
    if (!name) return;
    prefs.rows.push({
      id: `custom-${Date.now()}`,
      type: 'filter',
      title: name,
      section: lib.value,
      sort: sort.value,
      unwatched: unwatched.checked,
      genre: genre.value || undefined,
      genreTitle: genre.value ? genre.selectedOptions[0].textContent : undefined,
      decade: decade.value || undefined,
      visible: true,
    });
    await savePrefs();
    msg.textContent = `Added “${name}” to the end of Home.`;
    title.value = '';
    onAdded();
  });
  return form;
}
