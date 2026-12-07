// Seerr inside Marquee: "Request more episodes" on shows with seasons nobody has requested, and
// "Report an issue" on movies, shows, and episodes. Marquee signs in to Seerr automatically with
// the user's Plex account (main.js seerrCall). If Seerr refuses, the user is asked to sign in on
// the Seerr site once, then try again.
import { h, episodeCode } from './util.js';
import { state } from './app.js';
import { dialog, toast } from './menu.js';

export const DEFAULT_SEERR = 'https://overseerr.camjewell.com';

// The Seerr address from Settings. An empty setting turns the Seerr features off.
export function seerrBase() {
  const v = state.prefs?.seerrUrl;
  const base = (v == null ? DEFAULT_SEERR : String(v)).trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/]+/.test(base) ? base : null;
}

// The TMDB ID from Plex's Guid list (tmdb://1399).
function tmdbId(item) {
  const g = (item?.Guid || []).find((x) => x.id?.startsWith('tmdb://'));
  return g ? g.id.slice('tmdb://'.length) : null;
}

// The title's Seerr page. An episode opens its show's page.
export function seerrPage(item, show) {
  const look = item.type === 'episode' ? show : item;
  const base = seerrBase();
  const id = tmdbId(look);
  if (!base || !id || (look.type !== 'movie' && look.type !== 'show')) return null;
  return `${base}/${look.type === 'movie' ? 'movie' : 'tv'}/${id}`;
}

class SignInNeeded extends Error {}
class NoAccess extends Error {}

async function call(path, method = 'GET', body) {
  const base = seerrBase();
  if (!base) throw new Error('Add the Seerr address in Settings first.');
  const r = await window.marquee.seerr(base, path, method, body);
  if (r?.signin) throw new SignInNeeded(r.error || 'Seerr did not accept the sign-in.');
  // The web version can't reach Seerr (no cross-origin access).
  if (!r || r.status === 0) throw new NoAccess('Seerr can only be reached from the desktop app.');
  let data = null;
  try {
    data = r.text ? JSON.parse(r.text) : null;
  } catch {}
  if (r.status < 200 || r.status >= 300) throw new Error(data?.message || `Seerr returned HTTP ${r.status}.`);
  return data;
}

// Runs a Seerr action. When Seerr refuses the automatic sign-in, asks the user to sign in on the
// Seerr site, then offers to try again. In the web version, opens the Seerr page instead.
async function withSeerr(fallbackUrl, action) {
  try {
    return await action();
  } catch (e) {
    if (e instanceof NoAccess) {
      if (fallbackUrl) window.marquee.openExternal(fallbackUrl);
      else toast(e.message, { error: true });
    } else if (e instanceof SignInNeeded) {
      dialog(
        'Sign in to Seerr',
        [
          h('p', {}, 'Marquee signs in to Seerr with your Plex account, but Seerr did not accept it.'),
          h('p', { class: 'muted' }, e.message),
          h('p', {}, 'Open Seerr, choose Sign in with Plex, then come back and choose Try again.'),
        ],
        [
          { label: 'Cancel' },
          { label: 'Open Seerr', run: () => (window.marquee.openExternal(`${seerrBase()}/login`), false) },
          { label: 'Try again', primary: true, run: () => void withSeerr(fallbackUrl, action) },
        ],
      );
    } else toast(e.message || String(e), { error: true });
  }
}

// ---------- requests ----------
const MEDIA_UNKNOWN = 1;
const MEDIA_DELETED = 7;
const REQUEST_DECLINED = 3;
const REQUEST_APPROVED = 2;

// Seasons Seerr would offer under its Request More button: seasons other than specials with no
// Seerr status (available, partly available, processing, or blocked) and no request that is
// waiting or approved.
function requestable(tv) {
  const media = tv.mediaInfo;
  // Seerr hasn't scanned this show yet; its page would offer a full request, not "more".
  if (!media) return [];
  const covered = new Set();
  for (const s of media.seasons || []) if (s.status !== MEDIA_UNKNOWN && s.status !== MEDIA_DELETED) covered.add(s.seasonNumber);
  for (const req of media.requests || []) if (req.status !== REQUEST_DECLINED) for (const s of req.seasons || []) covered.add(s.seasonNumber);
  return (tv.seasons || []).filter((s) => s.seasonNumber > 0 && !covered.has(s.seasonNumber));
}

// For the show page: { seasons } that can be requested, or { signin: true } when Seerr refused the
// automatic sign-in (the button then shows and asks the user to sign in). Null when Seerr is off
// or unreachable.
export async function requestState(show) {
  const id = tmdbId(show);
  if (!seerrBase() || !id) return null;
  try {
    return { seasons: requestable(await call(`/api/v1/tv/${id}`)) };
  } catch (e) {
    if (e instanceof SignInNeeded) return { signin: true };
    return null;
  }
}

// The request dialog: every requestable season, checked. onDone(left) gets the seasons still
// requestable afterward.
export function requestMore(show, onDone) {
  const id = tmdbId(show);
  return withSeerr(seerrPage(show), async () => {
    const tv = await call(`/api/v1/tv/${id}`);
    const seasons = requestable(tv);
    if (!seasons.length) {
      toast('Every season of this show is already requested or in the library.');
      onDone?.([]);
      return;
    }
    const boxes = seasons.map((s) => {
      const box = h('input', { type: 'checkbox', checked: true, value: String(s.seasonNumber) });
      const eps = s.episodeCount ? `${s.episodeCount} episode${s.episodeCount === 1 ? '' : 's'}` : 'Not announced yet';
      const aired = s.airDate && Date.parse(s.airDate) > Date.now() ? `, starts ${new Date(s.airDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` : '';
      return { s, box, row: h('label', { class: 'setting' }, box, h('span', {}, h('strong', {}, s.name || `Season ${s.seasonNumber}`), h('small', {}, eps + aired))) };
    });
    dialog(
      `Request ${show.title}`,
      [h('p', {}, 'Choose the seasons to add. They download automatically once they are available.'), h('div', { class: 'seerr-seasons' }, boxes.map((b) => b.row))],
      [
        { label: 'Cancel' },
        {
          label: 'Request',
          primary: true,
          run: async () => {
            const chosen = boxes.filter((b) => b.box.checked).map((b) => b.s.seasonNumber);
            if (!chosen.length) {
              toast('Choose at least one season.', { error: true });
              return false;
            }
            let ok = false;
            await withSeerr(null, async () => {
              const req = await call('/api/v1/request', 'POST', { mediaType: 'tv', mediaId: Number(id), tvdbId: tv.externalIds?.tvdbId || undefined, seasons: chosen });
              const what = chosen.length === 1 ? `Season ${chosen[0]}` : `${chosen.length} seasons`;
              toast(req?.status === REQUEST_APPROVED ? `Requested ${what}. It downloads when it is available.` : `Requested ${what}. It is waiting for approval.`);
              ok = true;
            });
            if (ok) onDone?.(seasons.filter((s) => !chosen.includes(s.seasonNumber)));
            return ok ? undefined : false;
          },
        },
      ],
    );
  });
}

// ---------- issues ----------
const ISSUE_TYPES = [
  [1, 'Video'],
  [2, 'Audio'],
  [3, 'Subtitles'],
  [4, 'Other'],
];

// The issue dialog. An episode is filled in; a show offers a season and episode; a movie needs neither.
export function reportIssue(item, show) {
  const look = item.type === 'episode' ? show : item;
  const id = tmdbId(look);
  const kind = look.type === 'movie' ? 'movie' : 'tv';
  return withSeerr(seerrPage(item, show), async () => {
    if (!id) throw new Error('Plex has no TMDB ID for this title, so Seerr cannot find it.');
    const media = await call(`/api/v1/${kind}/${id}`);
    const mediaId = media?.mediaInfo?.id;
    if (!mediaId) throw new Error('Seerr does not list this title yet. Try again after its next library scan.');

    const type = h('select', { 'aria-label': 'Problem' }, ISSUE_TYPES.map(([v, label]) => h('option', { value: String(v) }, label)));
    const message = h('textarea', { rows: 4, maxlength: 2000, placeholder: 'What is wrong? For example: the audio is out of sync after 20 minutes.', 'aria-label': 'Description' });
    const fields = [h('label', { class: 'field' }, h('span', {}, 'Problem'), type)];
    let where = () => ({});
    if (item.type === 'episode') {
      fields.unshift(h('p', {}, h('strong', {}, `${show.title} ${episodeCode(item)}`), item.title ? ` “${item.title}”` : ''));
      where = () => ({ problemSeason: item.parentIndex, problemEpisode: item.index });
    } else if (kind === 'tv') {
      const seasons = (media.seasons || []).filter((s) => s.seasonNumber > 0);
      const season = h('select', { 'aria-label': 'Season' }, h('option', { value: '0' }, 'All seasons'), seasons.map((s) => h('option', { value: String(s.seasonNumber) }, s.name || `Season ${s.seasonNumber}`)));
      const episode = h('select', { 'aria-label': 'Episode', disabled: true }, h('option', { value: '0' }, 'All episodes'));
      season.addEventListener('change', () => {
        const s = seasons.find((x) => x.seasonNumber === Number(season.value));
        const n = s?.episodeCount || 0;
        episode.replaceChildren(h('option', { value: '0' }, 'All episodes'), ...Array.from({ length: n }, (_, i) => h('option', { value: String(i + 1) }, `Episode ${i + 1}`)));
        episode.disabled = !n;
      });
      fields.push(h('label', { class: 'field' }, h('span', {}, 'Season'), season), h('label', { class: 'field' }, h('span', {}, 'Episode'), episode));
      where = () => ({ problemSeason: Number(season.value), problemEpisode: Number(season.value) ? Number(episode.value) : 0 });
    }
    fields.push(h('label', { class: 'field' }, h('span', {}, 'Description'), message));

    dialog(
      'Report an issue',
      h('div', { class: 'seerr-issue' }, fields),
      [
        { label: 'Cancel' },
        {
          label: 'Report',
          primary: true,
          run: async () => {
            const text = message.value.trim();
            if (!text) {
              toast('Describe the problem first.', { error: true });
              message.focus();
              return false;
            }
            let ok = false;
            await withSeerr(null, async () => {
              await call('/api/v1/issue', 'POST', { issueType: Number(type.value), message: text, mediaId, ...where() });
              toast('Issue reported to Seerr.');
              ok = true;
            });
            return ok ? undefined : false;
          },
        },
      ],
    );
    setTimeout(() => type.focus(), 0);
  });
}
