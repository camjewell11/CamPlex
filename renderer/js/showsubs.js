// Subtitles for a whole show. Plex keeps the subtitle choice per file, so the Subtitles dialog on a
// show page sets it on every episode (PUT /library/parts/<id>, the same call the player makes).
// Marquee also remembers the language for the show (prefs.showSubtitles), and the player applies
// it to episodes added later. Changing the subtitle language in the player updates that choice.
import { h, episodeCode } from './util.js';
import { state, savePrefs } from './app.js';
import { dialog, toast } from './menu.js';

const TEXT_SUBS = new Set(['srt', 'subrip', 'ass', 'ssa', 'webvtt', 'vtt', 'text']); // as in player.js
const isSdh = (s) => !!s.hearingImpaired || /\b(sdh|cc|hearing)/i.test(`${s.title || ''} ${s.displayTitle || ''}`);
const langOf = (s) => s.languageCode || 'und';

let names = null;
function languageName(code, fallback) {
  if (code === 'und') return 'Unknown language';
  try {
    names ||= new Intl.DisplayNames(['en'], { type: 'language' });
    const n = names.of(code);
    if (n && n !== code) return n;
  } catch {
    /* fall back to Plex's name */
  }
  return fallback || code;
}

// The show's remembered choice: { lang: 'eng' | 'off', sdh: boolean }, or null.
export function showSubPref(showKey) {
  return (showKey && state.prefs?.showSubtitles?.[showKey]) || null;
}

export async function setShowSubPref(showKey, pref) {
  if (!showKey || !state.prefs) return;
  const all = (state.prefs.showSubtitles ||= {});
  if (pref) all[showKey] = pref;
  else delete all[showKey];
  await savePrefs();
}

// The best track in a language: not forced, SDH or not as asked, then one Marquee draws itself
// (an external text file) over one Plex must draw into the video.
export function pickTrack(subs, lang, sdh = false) {
  const list = subs.filter((s) => langOf(s) === lang && !s.forced);
  if (!list.length) return null;
  const score = (s) => (isSdh(s) === sdh ? 2 : 0) + (s.key && TEXT_SUBS.has(s.codec) ? 1 : 0);
  return list.reduce((best, s) => (score(s) > score(best) ? s : best), list[0]);
}

// The stream to select for this choice: a track, 0 to turn subtitles off, or undefined when the
// file already matches (or has no track in the language).
export function wantedStream(subs, pref) {
  const sel = subs.find((s) => s.selected);
  if (pref.lang === 'off') return sel && !sel.forced ? 0 : undefined;
  if (sel && langOf(sel) === pref.lang && !sel.forced) return undefined;
  return pickTrack(subs, pref.lang, pref.sdh) || undefined;
}

const subsOf = (ep) => (ep.Media || []).map((m) => ({ part: m.Part?.[0], subs: (m.Part?.[0]?.Stream || []).filter((s) => s.streamType === 3) })).filter((x) => x.part);

// Every episode of the show with its streams, 50 to a request.
async function episodesWithStreams(show) {
  const { plex } = state;
  const leaves = (await plex.get(`/library/metadata/${show.ratingKey}/allLeaves`)).Metadata || [];
  const out = [];
  for (let i = 0; i < leaves.length; i += 50) {
    const ids = leaves.slice(i, i + 50).map((e) => e.ratingKey).join(',');
    out.push(...((await plex.get(`/library/metadata/${ids}`)).Metadata || []));
  }
  return out.sort((a, b) => (a.parentIndex || 0) - (b.parentIndex || 0) || (a.index || 0) - (b.index || 0));
}

// The Subtitles dialog on a show page.
export async function showSubtitles(show) {
  let eps;
  try {
    eps = await episodesWithStreams(show);
  } catch (e) {
    toast(`Could not read the episodes: ${e.message}`, { error: true });
    return;
  }
  if (!eps.length) {
    toast('This show has no episodes yet.');
    return;
  }
  // Languages by how many episodes have a track in them.
  const counts = new Map();
  for (const ep of eps) {
    const langs = new Set(subsOf(ep).flatMap((x) => x.subs.filter((s) => !s.forced).map(langOf)));
    for (const l of langs) {
      const c = counts.get(l) || { n: 0, name: null };
      c.n++;
      c.name ||= ep.Media.flatMap((m) => m.Part?.[0]?.Stream || []).find((s) => s.streamType === 3 && langOf(s) === l)?.displayTitle;
      counts.set(l, c);
    }
  }
  const langs = [...counts.entries()].filter(([l]) => l !== 'und').sort((a, b) => b[1].n - a[1].n || languageName(a[0]).localeCompare(languageName(b[0])));
  const pref = showSubPref(show.ratingKey);
  const initial = pref?.lang || (counts.has('eng') ? 'eng' : langs[0]?.[0] || 'off');

  const lang = h(
    'select',
    { 'aria-label': 'Language' },
    h('option', { value: 'off', selected: initial === 'off' }, 'Off'),
    langs.map(([l, c]) => h('option', { value: l, selected: l === initial }, `${languageName(l, c.name)} (${c.n} of ${eps.length} episodes)`)),
  );
  const seasons = [...new Set(eps.map((e) => e.parentIndex))].sort((a, b) => a - b);
  const scope = h(
    'select',
    { 'aria-label': 'Episodes' },
    h('option', { value: 'all' }, 'All seasons'),
    seasons.length > 1 ? seasons.map((n) => h('option', { value: String(n) }, n === 0 ? 'Specials' : `Season ${n}`)) : null,
  );
  const sdh = h('input', { type: 'checkbox', checked: !!pref?.sdh });
  const sdhRow = h('label', { class: 'setting' }, sdh, h('span', {}, h('strong', {}, 'Prefer SDH tracks'), h('small', {}, 'These include sound descriptions, for example [door slams].')));
  const note = h('p', { class: 'muted small' }, '');
  const sync = () => {
    sdhRow.hidden = lang.value === 'off';
    note.textContent =
      scope.value === 'all'
        ? 'Marquee also uses this choice for episodes added later. Other Plex apps follow it for the episodes that are here now.'
        : 'Only this season changes. Marquee keeps the choice for the rest of the show.';
  };
  lang.addEventListener('change', sync);
  scope.addEventListener('change', sync);
  sync();

  dialog(
    'Subtitles',
    h(
      'div',
      { class: 'seerr-issue' },
      h('p', {}, h('strong', {}, show.title)),
      h('label', { class: 'field' }, h('span', {}, 'Language'), lang),
      seasons.length > 1 ? h('label', { class: 'field' }, h('span', {}, 'Episodes'), scope) : null,
      sdhRow,
      note,
    ),
    [
      { label: 'Cancel' },
      {
        label: 'Apply',
        primary: true,
        run: async () => {
          const choice = lang.value === 'off' ? { lang: 'off' } : { lang: lang.value, sdh: sdh.checked };
          const picked = scope.value === 'all' ? eps : eps.filter((e) => String(e.parentIndex) === scope.value);
          try {
            const r = await applyTo(picked, choice);
            if (scope.value === 'all') await setShowSubPref(show.ratingKey, choice);
            toast(summary(r, choice));
          } catch (e) {
            toast(`Could not change the subtitles: ${e.message}`, { error: true });
            return false;
          }
        },
      },
    ],
  );
}

async function applyTo(eps, choice) {
  const { plex } = state;
  const r = { changed: 0, missing: [] };
  for (const ep of eps) {
    const files = subsOf(ep);
    let has = choice.lang === 'off';
    for (const { part, subs } of files) {
      if (subs.some((s) => langOf(s) === choice.lang && !s.forced)) has = true;
      const want = wantedStream(subs, choice);
      if (want === undefined) continue;
      await plex.selectStreams(part.id, { subtitleStreamID: want === 0 ? 0 : want.id });
      r.changed++;
    }
    if (!has) r.missing.push(episodeCode(ep));
  }
  return r;
}

function summary(r, choice) {
  const n = (k) => `${k} episode${k === 1 ? '' : 's'}`;
  const name = choice.lang === 'off' ? '' : languageName(choice.lang);
  let text = choice.lang === 'off' ? `Subtitles turned off for ${n(r.changed)}.` : `${name} subtitles turned on for ${n(r.changed)}.`;
  if (!r.changed) text = choice.lang === 'off' ? 'Subtitles were already off.' : `Every episode with ${name} subtitles already uses them.`;
  if (r.missing.length) text += ` No ${name} track: ${r.missing.slice(0, 6).join(', ')}${r.missing.length > 6 ? ` and ${r.missing.length - 6} more` : ''}.`;
  return text;
}
