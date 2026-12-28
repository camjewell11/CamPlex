// Offline library: MP4 copies of movies and episodes that play without the Plex server.
// The queue runs in the main process, because switching Plex Home users reloads the page. It
// handles one title at a time: the server's download queue converts the title (see
// renderer/js/downloads.js for the endpoints), then this file downloads the result, the artwork,
// and the external subtitles into <folder>/<ratingKey>/. index.json holds the list. It never
// holds a token.
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');

const QUALITY = {
  1080: { bitrate: 12000, resolution: '1920x1080' },
  720: { bitrate: 4000, resolution: '1280x720' },
};
const MP4_PROFILE = 'add-transcode-target(type=videoProfile&context=static&protocol=http&container=mp4&videoCodec=h264&audioCodec=aac&replace=true)';
const LIBRARY = 'com.plexapp.plugins.library';
const FILE_NAME = /^(video\.mp4|poster\.jpg|art\.jpg|thumb\.jpg|sub\d+\.txt)$/;
const TYPES = { '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.txt': 'text/plain; charset=utf-8' };
const TEXT_SUBTITLES = new Set(['srt', 'subrip', 'ass', 'ssa', 'vtt', 'webvtt', 'mov_text']);
const RETRY_MS = 60 * 1000;
const SPARE_BYTES = 500 * 1024 * 1024; // Space to leave free on the drive.
const WATCHED_AT = 0.9;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isKey = (k) => /^\d+$/.test(String(k));

// A problem that waiting doesn't solve. Any other error counts as a lost connection and is retried.
class Permanent extends Error {}
class Stopped extends Error {}

function createOffline({ app, net, dialog, shell, getWindow, credentials, plexHeaders, readSettings, writeSettings }) {
  // From source, a separate folder keeps tests away from the installed app's downloads.
  const envDir = app.isPackaged ? null : process.env.MARQUEE_OFFLINE_DIR;
  const defaultDir = () => envDir || path.join(app.getPath('userData'), app.isPackaged ? 'Offline' : 'Offline-dev');
  const customDir = () => (app.isPackaged && readSettings().offlineDir) || null;
  const folder = () => customDir() || defaultDir();

  let index = null; // { version, seq, accounts, entries: { <ratingKey>: entry } }
  let indexDir = null;
  let saving = Promise.resolve();
  let running = false;
  let retryTimer = null;
  let current = null; // { key, abort } while an entry converts or downloads
  let adding = Promise.resolve();
  let syncing = null;
  let moving = false;
  let queueCache = null; // { token, id }

  // ---------- index ----------
  const missing = () => !!customDir() && !fs.existsSync(folder());
  // Loads the index of the current folder. Throws when the chosen folder is gone (an unplugged
  // drive), so nothing gets written to a place the user didn't pick.
  function load() {
    const dir = folder();
    if (missing()) {
      index = null;
      indexDir = null;
      throw new Error(`The downloads folder isn't available: ${dir}`);
    }
    if (index && indexDir === dir) return index;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'index.json');
    let data = null;
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8'); // A read error must not look like an empty list.
      try {
        data = JSON.parse(text);
        if (!data || typeof data.entries !== 'object') data = null;
      } catch {
        data = null;
      }
      if (!data) fs.renameSync(file, path.join(dir, `index-${Date.now()}.bad`));
    }
    index = data || { version: 1, seq: 0, accounts: {}, entries: {} };
    index.accounts ||= {};
    indexDir = dir;
    // The app closed in the middle of these.
    for (const e of Object.values(index.entries)) if (['converting', 'downloading'].includes(e.state)) e.state = 'queued';
    return index;
  }
  // Writes run one after another, each through a temporary file.
  function save() {
    const data = index;
    const dir = indexDir;
    saving = saving
      .then(async () => {
        if (!fs.existsSync(dir)) return;
        const tmp = path.join(dir, 'index.json.tmp');
        await fsp.writeFile(tmp, JSON.stringify(data));
        await fsp.rename(tmp, path.join(dir, 'index.json'));
      })
      .catch((err) => console.error('[offline] index', err.message));
    return saving;
  }
  const entryDir = (key) => path.join(indexDir, String(key));

  // ---------- account ----------
  const account = () => {
    const c = credentials();
    if (!c?.server?.uri || !c.serverToken) return null;
    return { ...c, hash: crypto.createHash('sha256').update(c.userToken || c.serverToken).digest('hex').slice(0, 24), id: c.server.machineId || c.server.uri };
  };
  // The Plex user that is signed in. The answer is kept by token hash, so it also works offline.
  async function userId() {
    const c = account();
    if (!c) return null;
    const known = load().accounts[c.hash];
    if (known) return known;
    const r = await net.fetch('https://clients.plex.tv/api/v2/user', { headers: plexHeaders(c.userToken), signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`plex.tv returned HTTP ${r.status}.`);
    const { uuid } = await r.json();
    if (!uuid) throw new Error('plex.tv returned no user.');
    load().accounts[c.hash] = uuid;
    save();
    return uuid;
  }
  const knownUser = () => {
    const c = account();
    return c && index ? index.accounts[c.hash] || null : null;
  };

  // ---------- server ----------
  function serverUrl(c, p, params = {}) {
    const u = new URL(c.server.uri.replace(/\/$/, '') + p);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, v);
    return u.toString();
  }
  async function raw(c, p, { params, method = 'GET', headers, signal, timeout = 20000 } = {}) {
    const signals = [signal, timeout ? AbortSignal.timeout(timeout) : null].filter(Boolean);
    return net.fetch(serverUrl(c, p, params), {
      method,
      headers: { ...plexHeaders(c.serverToken), 'X-Plex-Platform': 'Chrome', ...headers },
      signal: signals.length ? AbortSignal.any(signals) : undefined,
    });
  }
  async function api(c, p, opts) {
    const r = await raw(c, p, opts);
    if (r.status >= 500) throw new Error(`The Plex server returned HTTP ${r.status}.`);
    if (!r.ok) throw Object.assign(new Permanent(`The Plex server returned HTTP ${r.status}.`), { status: r.status });
    const text = await r.text();
    try {
      return JSON.parse(text).MediaContainer || {};
    } catch {
      return {};
    }
  }
  async function serverQueue(c) {
    if (queueCache?.token === c.serverToken) return queueCache.id;
    const id = (await api(c, '/downloadQueue', { method: 'POST' })).DownloadQueue?.[0]?.id;
    if (!id) throw new Permanent('This Plex server has no download queue.');
    queueCache = { token: c.serverToken, id };
    return id;
  }
  function dropServerItem(c, e) {
    const s = e.serverItem;
    e.serverItem = null;
    if (s && c) api(c, `/downloadQueue/${s.queue}/items/${s.id}`, { method: 'DELETE' }).catch(() => {});
  }

  // ---------- what the page sees ----------
  function view(e, user) {
    const p = e.progress[user] || {};
    return {
      key: e.key,
      meta: e.meta,
      quality: e.quality,
      state: e.state,
      note: e.note || null,
      percent: e.percent || 0,
      received: e.received || 0,
      total: e.total || 0,
      burned: !!e.burned,
      subs: e.subs || [],
      added: e.added,
      offset: p.offset || 0,
      watched: !!p.watched,
      at: p.at || 0,
      pending: !!(p.mark || p.moved),
    };
  }
  const send = (v) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) w.webContents.send('offline:update', v);
  };
  const lastSent = new Map();
  // Progress events are limited to two a second for each title. State changes always go out.
  function changed(e, force = true) {
    const now = Date.now();
    if (!force && now - (lastSent.get(e.key) || 0) < 500) return;
    lastSent.set(e.key, now);
    const user = knownUser();
    if (user && e.users.includes(user)) send({ entry: view(e, user) });
  }
  async function list() {
    const base = { folder: folder(), custom: !!customDir(), missing: missing(), moving, entries: [] };
    if (base.missing) return base;
    load();
    const user = await userId().catch(() => null);
    if (!user) return base;
    base.entries = Object.values(index.entries)
      .filter((e) => e.users.includes(user))
      .sort((a, b) => a.seq - b.seq)
      .map((e) => view(e, user));
    if (!base.entries.length) return base;
    pump(); // A switch to this user can bring back titles that waited for them.
    const s = await fsp.statfs(folder()).catch(() => null);
    if (s) base.free = s.bavail * s.bsize;
    return base;
  }

  // ---------- add and remove ----------
  const names = (list, n = 20) => (list || []).slice(0, n).map((x) => x.tag);
  function keepMeta(m) {
    const out = {};
    for (const k of ['ratingKey', 'type', 'title', 'year', 'summary', 'tagline', 'studio', 'duration', 'index', 'parentIndex', 'parentTitle', 'parentRatingKey', 'grandparentTitle', 'grandparentRatingKey', 'contentRating', 'originallyAvailableAt'])
      if (m[k] !== undefined) out[k] = m[k];
    out.genres = names(m.Genre);
    out.directors = names(m.Director);
    out.cast = names(m.Role, 10);
    out.markers = (m.Marker || []).map((x) => ({ type: x.type, start: x.startTimeOffset, end: x.endTimeOffset, final: !!x.final }));
    return out;
  }
  const stateOf = (m) => ({ offset: Number(m.viewOffset) || 0, watched: (m.viewCount || 0) > 0, at: (m.lastViewedAt || 0) * 1000 });

  async function add(items, quality) {
    if (moving) throw new Error('Marquee is moving the downloads folder. Try again when it finishes.');
    const q = QUALITY[quality] ? String(quality) : '1080';
    const want = new Map((Array.isArray(items) ? items : []).filter((i) => isKey(i?.key)).map((i) => [String(i.key), Number(i.mediaIndex) || 0]));
    if (!want.size) throw new Error('Nothing to download.');
    const c = account();
    const user = await userId();
    if (!c || !user) throw new Error('Sign in first.');
    load();
    const keys = [...want.keys()];
    let added = 0;
    let already = 0;
    for (let i = 0; i < keys.length; i += 50) {
      const part = keys.slice(i, i + 50);
      const found = new Map(((await api(c, `/library/metadata/${part.join(',')}`, { params: { includeMarkers: 1 } })).Metadata || []).map((m) => [String(m.ratingKey), m]));
      for (const key of part) {
        const m = found.get(key);
        if (!m || !['movie', 'episode'].includes(m.type)) continue;
        const e = index.entries[key];
        if (e && e.server !== c.id) throw new Error(`${m.title} is already saved from another Plex server.`);
        if (e) {
          if (e.users.includes(user) && e.state !== 'failed') {
            already++;
            continue;
          }
          if (!e.users.includes(user)) {
            e.users.push(user);
            e.progress[user] = stateOf(m);
          }
          if (e.state === 'failed') Object.assign(e, { state: 'queued', note: null });
          added++;
          continue;
        }
        index.entries[key] = {
          key,
          seq: ++index.seq,
          server: c.id,
          users: [user],
          meta: keepMeta(m),
          art: { poster: m.type === 'episode' ? m.grandparentThumb || m.thumb : m.thumb, art: m.art || m.grandparentArt, thumb: m.type === 'episode' ? m.thumb : null },
          mediaIndex: want.get(key),
          quality: q,
          state: 'queued',
          added: Date.now(),
          subs: [],
          progress: { [user]: stateOf(m) },
        };
        added++;
      }
    }
    await save();
    send({ list: true });
    pump();
    return { added, already };
  }

  async function remove(keys) {
    if (moving) throw new Error('Marquee is moving the downloads folder. Try again when it finishes.');
    load();
    const user = await userId();
    for (const key of [].concat(keys).map(String).filter(isKey)) {
      const e = index.entries[key];
      if (!e || !e.users.includes(user)) continue;
      e.users = e.users.filter((u) => u !== user);
      delete e.progress[user];
      if (e.users.length) continue;
      delete index.entries[key];
      if (current?.key === key) {
        current.abort.abort();
        await current.done;
      }
      dropServerItem(account(), e);
      await fsp.rm(entryDir(key), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((err) => console.error('[offline] remove', err.message));
    }
    await save();
    send({ list: true });
  }

  async function retry(key) {
    const e = load().entries[String(key)];
    if (!e || !e.users.includes(await userId())) return;
    if (e.state === 'failed') Object.assign(e, { state: 'queued', note: null });
    await save();
    changed(e);
    pump();
  }

  // ---------- queue ----------
  // Only the signed-in user's titles run: another user's token might not reach them.
  function next() {
    const c = account();
    const user = knownUser();
    if (!c || !user) return null;
    return Object.values(index.entries)
      .filter((e) => e.state === 'queued' && e.server === c.id && e.users.includes(user))
      .sort((a, b) => a.seq - b.seq)[0];
  }
  async function pump() {
    clearTimeout(retryTimer);
    if (running || moving) return;
    running = true;
    try {
      load();
      for (let e = next(); e && !moving; e = next()) {
        let finish;
        current = { key: e.key, abort: new AbortController(), done: new Promise((r) => (finish = r)) };
        try {
          await fetchEntry(account(), e, current.abort.signal);
          Object.assign(e, { state: 'done', note: null, percent: 100 });
        } catch (err) {
          if (current.abort.signal.aborted) e.state = 'queued';
          else if (err instanceof Permanent) {
            Object.assign(e, { state: 'failed', note: err.message });
            dropServerItem(account(), e);
          } else {
            Object.assign(e, { state: 'queued', note: 'Waiting for the Plex server' });
            console.error('[offline]', e.key, err.message);
            retryTimer = setTimeout(pump, RETRY_MS);
            break;
          }
        } finally {
          current = null;
          finish();
          if (index.entries[e.key]) {
            save();
            changed(e);
          }
        }
      }
    } catch (err) {
      console.error('[offline] queue', err.message);
      retryTimer = setTimeout(pump, RETRY_MS);
    } finally {
      running = false;
    }
  }

  async function fetchEntry(c, e, signal) {
    const stopped = () => {
      if (signal.aborted) throw new Stopped();
    };
    const dir = entryDir(e.key);
    await fsp.mkdir(dir, { recursive: true });
    Object.assign(e, { state: 'converting', note: null, percent: 0, received: 0, total: 0 });
    changed(e);
    if (!e.serverItem) {
      await fsp.rm(path.join(dir, 'video.mp4.part'), { force: true });
      await extras(c, e, dir, signal);
      stopped();
      await enqueue(c, e, signal);
      await save();
    }
    // Wait for the conversion. A long movie takes minutes.
    for (;;) {
      stopped();
      const items = (await api(c, `/downloadQueue/${e.serverItem.queue}/items`, { signal })).DownloadQueueItem || [];
      const it = items.find((x) => x.id === e.serverItem.id);
      if (!it) {
        // The server forgot the item (for example after a restart), so the partial file is useless.
        e.serverItem = null;
        if (e.requeued) throw new Permanent('The server dropped the conversion.');
        e.requeued = true;
        return fetchEntry(c, e, signal);
      }
      if (it.status === 'error') throw new Permanent(it.error === 'sourceFileUnavailable' ? 'The server could not read the file.' : `The server could not convert the file (${it.error || 'unknown error'}).`);
      if (it.status === 'available') break;
      e.percent = it.TranscodeSession?.progress || 0;
      changed(e, false);
      await sleep(2000);
    }
    e.state = 'downloading';
    changed(e);
    await transfer(c, e, dir, signal);
    delete e.requeued;
    dropServerItem(c, e);
  }

  // Adds the title to the server's queue. offline:owned waits for this, so the page never deletes
  // an item whose ID isn't recorded yet.
  function enqueue(c, e, signal) {
    const run = async () => {
      const queue = await serverQueue(c);
      const q = QUALITY[e.quality];
      const r = await api(c, `/downloadQueue/${queue}/add`, {
        method: 'POST',
        params: {
          keys: `/library/metadata/${e.key}`,
          mediaIndex: e.mediaIndex,
          videoBitrate: q.bitrate,
          videoResolution: q.resolution,
          subtitles: e.burned ? 'burn' : 'none',
          'X-Plex-Platform': 'Chrome',
          'X-Plex-Client-Profile-Extra': MP4_PROFILE,
        },
      });
      const id = r.AddedQueueItems?.[0]?.id;
      if (!id) throw new Permanent('The server did not accept the title.');
      e.serverItem = { queue, id };
      if (signal.aborted) throw new Stopped();
    };
    const p = run();
    adding = p.catch(() => {});
    return p;
  }

  // Artwork, fresh details, and external text subtitles. An embedded subtitle can't be extracted
  // (PMS 1.43.5 returns 501), so a selected one is drawn into the picture during the conversion.
  async function extras(c, e, dir, signal) {
    const m = (await api(c, `/library/metadata/${e.key}`, { params: { includeMarkers: 1 }, signal })).Metadata?.[0];
    if (!m) throw new Permanent('This title is no longer on the server.');
    e.meta = keepMeta(m);
    const streams = ((m.Media?.[e.mediaIndex] || m.Media?.[0])?.Part?.[0]?.Stream || []).filter((s) => s.streamType === 3);
    const selected = streams.find((s) => s.selected);
    const isText = (s) => s.key && TEXT_SUBTITLES.has(s.codec);
    e.burned = !!selected && !isText(selected);
    e.subs = [];
    for (const s of streams.filter(isText)) {
      const r = await raw(c, s.key, { signal });
      if (!r.ok) continue;
      const file = `sub${e.subs.length}.txt`;
      await fsp.writeFile(path.join(dir, file), await r.text());
      e.subs.push({ file, codec: s.codec, lang: s.languageCode || 'und', label: s.extendedDisplayTitle || s.displayTitle || s.language || 'Subtitles', on: s === selected });
    }
    const pictures = [
      ['poster.jpg', e.art.poster, 480, 720],
      ['art.jpg', e.art.art, 1920, 1080],
      ['thumb.jpg', e.art.thumb, 640, 360],
    ];
    for (const [file, url, width, height] of pictures) {
      if (!url) continue;
      const r = await raw(c, '/photo/:/transcode', { params: { url, width, height, minSize: 1, upscale: 0 }, signal });
      if (r.ok) await fsp.writeFile(path.join(dir, file), Buffer.from(await r.arrayBuffer()));
    }
  }

  async function transfer(c, e, dir, signal) {
    const part = path.join(dir, 'video.mp4.part');
    let have = (await fsp.stat(part).catch(() => null))?.size || 0;
    // The connection can stall without an error, so a minute without data ends the attempt.
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), RETRY_MS);
    let fh = null;
    try {
      const r = await raw(c, `/downloadQueue/${e.serverItem.queue}/item/${e.serverItem.id}/media`, {
        headers: { Range: `bytes=${have}-`, Accept: '*/*' },
        signal: AbortSignal.any([signal, stall.signal]),
        timeout: 0,
      });
      if (r.status === 416 && have) {
        await fsp.rm(part, { force: true });
        throw new Error('The partial file did not match.');
      }
      if (r.status >= 500) throw new Error(`The Plex server returned HTTP ${r.status}.`);
      if (!r.ok) throw new Permanent(`The Plex server returned HTTP ${r.status}.`);
      if (r.status !== 206) have = 0;
      const total = r.status === 206 ? Number(/\/(\d+)$/.exec(r.headers.get('content-range') || '')?.[1]) || 0 : Number(r.headers.get('content-length')) || 0;
      const space = await fsp.statfs(dir).catch(() => null);
      if (space && total && total - have + SPARE_BYTES > space.bavail * space.bsize) throw new Permanent('There is not enough free space on the drive.');
      Object.assign(e, { total, received: have });
      fh = await fsp.open(part, have ? 'r+' : 'w');
      for await (const chunk of r.body) {
        clearTimeout(timer);
        timer = setTimeout(() => stall.abort(), RETRY_MS);
        await writeAll(fh, chunk, e.received);
        e.received += chunk.length;
        changed(e, false);
      }
      if (!e.received || (total && e.received !== total)) throw new Error('The download ended early.');
      await fh.sync();
    } catch (err) {
      if (err.code === 'ENOSPC') throw new Permanent('The drive is full.');
      if (['EACCES', 'EPERM', 'EROFS'].includes(err.code)) throw new Permanent(`Marquee can't write to the downloads folder (${err.code}).`);
      throw err;
    } finally {
      clearTimeout(timer);
      await fh?.close();
    }
    await fsp.rename(part, path.join(dir, 'video.mp4'));
    e.total = e.received;
  }
  async function writeAll(fh, chunk, at) {
    for (let done = 0; done < chunk.length; ) done += (await fh.write(chunk, done, chunk.length - done, at + done)).bytesWritten;
  }

  // ---------- watched state ----------
  // offset is the resume point in milliseconds. mark (watched or unwatched) and moved (a new resume
  // point) are changes that Plex doesn't have yet.
  async function mine(key) {
    const e = load().entries[String(key)];
    const user = await userId();
    return e && e.users.includes(user) ? { e, p: (e.progress[user] ||= { offset: 0, watched: false, at: 0 }) } : null;
  }
  async function progress(key, ms) {
    const x = await mine(key);
    if (!x || !(ms >= 0)) return;
    const len = x.e.meta.duration || 0;
    if (len && ms >= len * WATCHED_AT) Object.assign(x.p, { offset: 0, watched: true, mark: 'watched', moved: false });
    // Plex keeps no resume point in the first minute either.
    else if (ms >= 60000) Object.assign(x.p, { offset: Math.round(ms), moved: true });
    else return;
    x.p.at = Date.now();
    await save();
    changed(x.e);
  }
  async function mark(key, watched) {
    const x = await mine(key);
    if (!x) return;
    Object.assign(x.p, { offset: 0, watched: !!watched, mark: watched ? 'watched' : 'unwatched', moved: false, at: Date.now() });
    await save();
    changed(x.e);
    sync().catch(() => {});
  }
  // Exchanges watched states with Plex. The newer change wins. Returns the number sent.
  function sync() {
    syncing ||= doSync().finally(() => (syncing = null));
    return syncing;
  }
  async function doSync() {
    const c = account();
    const user = await userId();
    if (!c || !user) return { sent: 0 };
    const all = Object.values(load().entries).filter((e) => e.server === c.id && e.users.includes(user));
    let sent = 0;
    for (let i = 0; i < all.length; i += 50) {
      const part = all.slice(i, i + 50);
      const mc = await api(c, `/library/metadata/${part.map((e) => e.key).join(',')}`);
      const found = new Map((mc.Metadata || []).map((m) => [String(m.ratingKey), m]));
      for (const e of part) {
        const m = found.get(e.key);
        const p = e.progress[user];
        if (!m || !p) continue;
        const plex = stateOf(m);
        if ((!p.mark && !p.moved) || plex.at > p.at) {
          e.progress[user] = plex;
          continue;
        }
        const before = p.at;
        if (p.mark) await api(c, p.mark === 'watched' ? '/:/scrobble' : '/:/unscrobble', { params: { key: e.key, identifier: LIBRARY } });
        if (p.moved)
          await api(c, '/:/timeline', {
            params: { ratingKey: e.key, key: `/library/metadata/${e.key}`, identifier: LIBRARY, state: 'stopped', time: p.offset, duration: e.meta.duration },
          });
        // Playback might have moved on during the requests. Keep that newer change for the next sync.
        if (p.at === before) Object.assign(p, { mark: null, moved: false });
        sent++;
      }
    }
    await save();
    send({ list: true });
    return { sent };
  }

  // ---------- folder ----------
  async function chooseFolder(reset) {
    if (!app.isPackaged) throw new Error('The folder is fixed when Marquee runs from source. Set MARQUEE_OFFLINE_DIR.');
    let target = defaultDir();
    if (!reset) {
      const r = await dialog.showOpenDialog(getWindow(), { title: 'Choose a folder for downloads', properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return false;
      target = r.filePaths[0];
      // A folder of its own, so the numbered title folders don't mix with other files.
      if (path.basename(target) !== 'Marquee Offline' && target !== defaultDir()) target = path.join(target, 'Marquee Offline');
    }
    if (target === folder()) return false;
    if (moving) throw new Error('Marquee is already moving the downloads.');
    // The queue waits until the new folder is in the settings. Otherwise it writes to the old one.
    moving = true;
    try {
      await moveTo(target);
      const s = readSettings();
      if (target === defaultDir()) delete s.offlineDir;
      else s.offlineDir = target;
      writeSettings(s);
      index = null;
      load();
    } finally {
      moving = false;
      send({ list: true });
      pump();
    }
    return true;
  }
  async function moveTo(target) {
    await fsp.mkdir(target, { recursive: true });
    if (missing()) return; // The old folder is gone. Start with what the new one holds.
    load();
    const keys = Object.keys(index.entries);
    if (!keys.length) return;
    if (fs.existsSync(path.join(target, 'index.json'))) throw new Error('That folder already holds Marquee downloads. Choose another folder, or remove your current downloads first.');
    send({ list: true });
    const old = indexDir;
    try {
      if (current) {
        current.abort.abort();
        await current.done;
      }
      await saving;
      // Copy everything first. The old files go only after the new folder is complete.
      const need = (await Promise.all(keys.map((k) => size(path.join(old, k))))).reduce((a, b) => a + b, 0);
      const space = await fsp.statfs(target);
      if (need + SPARE_BYTES > space.bavail * space.bsize) throw new Error('There is not enough free space in that folder.');
      for (const k of keys) {
        if (!fs.existsSync(path.join(old, k))) continue;
        await fsp.cp(path.join(old, k), path.join(target, k), { recursive: true });
        if ((await size(path.join(old, k))) !== (await size(path.join(target, k)))) throw new Error('A copied file does not match the original.');
      }
      await saving;
      await fsp.writeFile(path.join(target, 'index.json'), JSON.stringify(index));
    } catch (err) {
      for (const k of [...keys, 'index.json']) await fsp.rm(path.join(target, k), { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    // The new folder is complete. A file that can't be deleted here must not undo the move.
    for (const k of [...keys, 'index.json']) await fsp.rm(path.join(old, k), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
  async function size(dir) {
    let n = 0;
    for (const f of await fsp.readdir(dir).catch(() => [])) n += (await fsp.stat(path.join(dir, f))).size;
    return n;
  }

  // ---------- files for the page: app://marquee/offline/<key>/<file> ----------
  async function serve(rel, req) {
    const none = () => new Response('Not found', { status: 404 });
    const [, key, file, more] = rel.split('/');
    if (more !== undefined || !isKey(key) || !FILE_NAME.test(file || '')) return none();
    let e;
    try {
      e = load().entries[key];
    } catch {
      return none();
    }
    if (!e || !e.users.includes(knownUser())) return none();
    let fh;
    try {
      fh = await fsp.open(path.join(entryDir(key), file), 'r');
    } catch {
      return none();
    }
    const len = (await fh.stat()).size;
    const headers = { 'Content-Type': TYPES[path.extname(file)], 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
    let start = 0;
    let end = len - 1;
    const ranged = m && (m[1] || m[2]);
    if (ranged) {
      if (m[1]) {
        start = Number(m[1]);
        if (m[2]) end = Math.min(end, Number(m[2]));
      } else start = Math.max(0, len - Number(m[2]));
      if (start > end) {
        await fh.close();
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${len}` } });
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${len}`;
    }
    headers['Content-Length'] = String(end - start + 1);
    let at = start;
    let open = true;
    const close = async () => {
      if (!open) return;
      open = false;
      await fh.close().catch(() => {});
    };
    // Reads on demand, so a paused video doesn't load the whole file into memory.
    const body = new ReadableStream(
      {
        async pull(ctl) {
          try {
            const n = Math.min(512 * 1024, end - at + 1);
            const buf = new Uint8Array(Math.max(n, 0));
            const got = n > 0 ? (await fh.read(buf, 0, n, at)).bytesRead : 0;
            if (got > 0) {
              at += got;
              ctl.enqueue(got === n ? buf : buf.subarray(0, got));
            }
            if (got <= 0 || at > end) {
              await close();
              ctl.close();
            }
          } catch (err) {
            const live = open; // False when the page canceled the request.
            await close();
            if (live) ctl.error(err);
          }
        },
        cancel: close,
      },
      { highWaterMark: 1 },
    );
    return new Response(body, { status: ranged ? 206 : 200, headers });
  }

  // ---------- setup ----------
  function setup(ipcMain) {
    ipcMain.handle('offline:list', () => list());
    ipcMain.handle('offline:add', (_e, { items, quality }) => add(items, quality));
    ipcMain.handle('offline:remove', (_e, keys) => remove(keys));
    ipcMain.handle('offline:retry', (_e, key) => retry(key));
    ipcMain.handle('offline:progress', (_e, { key, ms }) => progress(key, Number(ms)));
    ipcMain.handle('offline:mark', (_e, { key, watched }) => mark(key, watched));
    ipcMain.handle('offline:sync', () => sync());
    // The server queue items that belong to this file. downloads.js deletes the others.
    ipcMain.handle('offline:owned', async () => {
      await adding;
      try {
        return Object.values(load().entries).flatMap((e) => (e.serverItem ? [e.serverItem.id] : []));
      } catch {
        return null; // Unknown, so the page must not delete anything.
      }
    });
    ipcMain.handle('offline:folder', (_e, { reset } = {}) => chooseFolder(!!reset));
    ipcMain.handle('offline:showFolder', () => shell.openPath(folder()));
    // Continue what the last run left. userId() fills in the account first.
    setTimeout(() => {
      try {
        if (!missing() && fs.existsSync(path.join(folder(), 'index.json'))) userId().then(pump, () => (retryTimer = setTimeout(pump, RETRY_MS)));
      } catch (err) {
        console.error('[offline]', err.message);
      }
    }, 3000);
  }

  return { setup, serve };
}

module.exports = { createOffline };
