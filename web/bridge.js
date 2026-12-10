// Web version of the Electron bridge (preload.js): window.marquee for a browser, such as Safari on
// an iPhone. Everything main.js does goes here: plex.tv sign-in, finding the server, settings, and
// requests. Plex Media Server and plex.tv both allow requests from other web origins (CORS), so the
// page talks to them directly. Desktop-only features (downloads, Plex Companion, updates, the
// pop-out picture-in-picture window) report that they aren't available.
(() => {
  const VERSION = '__VERSION__';
  const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // The Android TV app (tv/) runs this page in a WebView and adds window.MarqueeTV.
  const TV = typeof window.MarqueeTV === 'object' && window.MarqueeTV !== null;
  const store = {
    get: (k) => {
      try {
        return JSON.parse(localStorage.getItem(`marquee.${k}`));
      } catch {
        return null;
      }
    },
    set: (k, v) => (v == null ? localStorage.removeItem(`marquee.${k}`) : localStorage.setItem(`marquee.${k}`, JSON.stringify(v))),
  };

  function clientId() {
    let id = store.get('clientId');
    if (!id) store.set('clientId', (id = crypto.randomUUID()));
    return id;
  }

  function plexHeaders(token) {
    const h = {
      Accept: 'application/json',
      'X-Plex-Product': 'Marquee',
      'X-Plex-Version': VERSION,
      'X-Plex-Client-Identifier': clientId(),
      'X-Plex-Platform': TV ? 'Android' : IOS ? 'iOS' : 'Web',
      'X-Plex-Device': TV ? 'Android TV' : IOS ? 'iPhone' : 'Web',
      'X-Plex-Device-Name': TV ? 'Marquee (TV)' : IOS ? 'Marquee (iPhone)' : 'Marquee (web)',
    };
    if (token) h['X-Plex-Token'] = token;
    return h;
  }

  async function fetchJson(url, opts = {}, timeoutMs = 10000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { ...opts, signal: ctrl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
      return await r.json();
    } finally {
      clearTimeout(t);
    }
  }

  // ---------- server ----------
  async function probe(uri, token) {
    try {
      // Without the Accept header, Plex answers in XML.
      const r = await fetchJson(`${uri}/identity?X-Plex-Token=${encodeURIComponent(token)}`, { headers: { Accept: 'application/json' } }, 4000);
      return r.MediaContainer?.machineIdentifier || null;
    } catch {
      return null;
    }
  }

  // A secure page can only use https connections (the plex.direct addresses). Local first, so at
  // home the stream stays on the home network; the remote address works away from home.
  async function discoverServer(userToken, preferId) {
    const resources = await fetchJson('https://clients.plex.tv/api/v2/resources?includeHttps=1&includeRelay=1', { headers: plexHeaders(userToken) });
    const servers = resources.filter((r) => (r.provides || '').includes('server'));
    servers.sort((a, b) => Number(b.clientIdentifier === preferId) - Number(a.clientIdentifier === preferId) || Number(b.owned) - Number(a.owned));
    for (const s of servers) {
      const token = s.accessToken || userToken;
      const conns = (s.connections || [])
        .filter((c) => c.uri.startsWith('https://'))
        .sort((a, b) => Number(a.relay) - Number(b.relay) || Number(b.local) - Number(a.local));
      // Try them all at once and take the best one that answers.
      const ok = await Promise.all(conns.map(async (c) => ((await probe(c.uri, token)) === s.clientIdentifier ? c : null)));
      const c = ok.find(Boolean);
      if (c) return { accessToken: token, info: { uri: c.uri, name: s.name, machineId: s.clientIdentifier } };
    }
    throw new Error('No reachable Plex server was found for this account.');
  }

  // ---------- sign-in ----------
  // plex.tv's sign-in page sends the browser back here (forwardUrl); the pending PIN survives the trip.
  async function finishPendingSignIn() {
    const pending = store.get('pendingPin');
    if (!pending) return;
    store.set('pendingPin', null);
    if (Date.now() - pending.at > 10 * 60 * 1000) return;
    const p = await fetchJson(`https://plex.tv/api/v2/pins/${pending.id}`, { headers: plexHeaders() }).catch(() => null);
    if (!p?.authToken) return;
    const server = await discoverServer(p.authToken);
    store.set('creds', { userToken: p.authToken, serverToken: server.accessToken, server: server.info });
  }

  // Shown on the sign-in screen, so a failed return trip doesn't look like nothing happened.
  let signInError = null;
  let ready = null;
  async function credentials() {
    ready ||= finishPendingSignIn().catch((e) => {
      console.error('sign-in', e);
      signInError = `Sign-in didn't finish: ${e.message || e}`;
    });
    await ready;
    return store.get('creds');
  }

  // The saved address can stop working when the phone leaves home; find the server again then.
  let checked = false;
  async function currentCreds() {
    const c = await credentials();
    if (!c || checked) return c;
    checked = true;
    if ((await probe(c.server.uri, c.serverToken)) === c.server.machineId) return c;
    try {
      const server = await discoverServer(c.userToken, c.server.machineId);
      const next = { ...c, serverToken: server.accessToken, server: server.info };
      store.set('creds', next);
      return next;
    } catch {
      return c;
    }
  }

  const PLEX_TV_HOSTS = new Set(['plex.tv', 'clients.plex.tv', 'discover.provider.plex.tv', 'metadata.provider.plex.tv']);

  // ---------- active stream ----------
  // When the page goes away mid-stream, end the transcode, as the desktop app does on close.
  let activeStream = null;
  addEventListener('pagehide', () => {
    for (const u of activeStream || []) fetch(u, { keepalive: true }).catch(() => {});
  });

  let wake = null;
  const noop = () => {};
  const off = () => noop;

  // On a TV, typing a Plex password with the remote is slow, so sign-in uses a link code instead:
  // the user enters it at plex.tv/link on a phone or computer, and this page asks plex.tv until it's linked.
  let linkTry = 0;
  async function linkSignIn(onStatus) {
    const attempt = ++linkTry;
    const pin = await fetchJson('https://plex.tv/api/v2/pins', { method: 'POST', headers: plexHeaders() });
    onStatus?.({ code: pin.code, text: `On your phone or computer, go to plex.tv/link and enter ${pin.code}.` });
    const until = Date.now() + (pin.expiresIn || 900) * 1000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2000));
      if (attempt !== linkTry) throw new Error('Sign-in canceled.');
      const p = await fetchJson(`https://plex.tv/api/v2/pins/${pin.id}`, { headers: plexHeaders() }).catch(() => null);
      if (!p?.authToken) continue;
      onStatus?.({ text: 'Linked. Finding your Plex server.' });
      const server = await discoverServer(p.authToken);
      store.set('creds', { userToken: p.authToken, serverToken: server.accessToken, server: server.info });
      checked = true;
      return server.info;
    }
    throw new Error('The code expired. Choose Sign in with Plex to get a new one.');
  }

  // The signed-in Plex Home user's uuid, saved with the sign-in once known.
  async function userUuid() {
    const c = await credentials();
    if (!c?.userToken) return null;
    if (c.userUuid) return c.userUuid;
    const me = await fetchJson('https://clients.plex.tv/api/v2/user', { headers: plexHeaders(c.userToken) }).catch(() => null);
    if (!me?.uuid) return null;
    store.set('creds', { ...store.get('creds'), userUuid: me.uuid });
    return me.uuid;
  }

  // Seerr calls on the TV go through Android (MainActivity.seerrCall), which answers here.
  const seerrWaiting = new Map();
  window.__tvSeerrDone = (id, r) => {
    seerrWaiting.get(id)?.(r);
    seerrWaiting.delete(id);
  };

  window.marquee = {
    platform: TV ? 'tv' : IOS ? 'ios' : 'web',
    web: true,
    tv: TV,
    auth: {
      async status() {
        const c = await currentCreds();
        return c ? { signedIn: true, server: c.server, token: c.serverToken, clientId: clientId(), version: VERSION } : { signedIn: false, error: signInError, clientId: clientId(), version: VERSION };
      },
      async start(onStatus) {
        if (TV) return linkSignIn(onStatus);
        const pin = await fetchJson('https://plex.tv/api/v2/pins?strong=true', { method: 'POST', headers: plexHeaders() });
        store.set('pendingPin', { id: pin.id, at: Date.now() });
        const back = location.href.split('#')[0];
        location.href =
          'https://app.plex.tv/auth#?' +
          new URLSearchParams({ clientID: clientId(), code: pin.code, forwardUrl: back, 'context[device][product]': 'Marquee' }).toString();
        return new Promise(noop);
      },
      cancel: async () => {
        linkTry++;
        store.set('pendingPin', null);
      },
      signOut: async () => store.set('creds', null),
    },
    // Settings (Home rows, featured, subtitles) are kept per Plex Home user. A user without their
    // own yet starts from this device's shared copy (the only copy before 2026-12-08).
    settings: {
      get: async () => {
        const id = await userUuid();
        return (id && store.get(`prefs.${id}`)) || store.get('prefs');
      },
      set: async (prefs) => {
        const id = await userUuid();
        store.set(id ? `prefs.${id}` : 'prefs', prefs);
      },
    },
    async request(url, method = 'GET', target) {
      const headers = { Accept: 'application/json' };
      if (target) headers['X-Plex-Target-Client-Identifier'] = String(target);
      const r = await fetch(url, { method, headers });
      return { status: r.status, text: await r.text() };
    },
    async plexTv(url, method = 'GET') {
      const u = new URL(url);
      if (u.protocol !== 'https:' || !PLEX_TV_HOSTS.has(u.hostname)) throw new Error('Only plex.tv addresses are allowed.');
      const c = await credentials();
      if (!c?.userToken) return { status: 401, text: '' };
      const r = await fetch(u.toString(), { method, headers: plexHeaders(c.userToken) });
      return { status: r.status, text: await r.text() };
    },
    // Seerr doesn't allow requests from other web origins, so the web version can't read it.
    // Seerr doesn't allow cross-origin requests, so web-serve.mjs relays them. Without the relay
    // (another static host), status 0 makes Marquee open the Seerr page instead.
    seerr: async (base, path, method, body) => {
      if (TV) {
        const c = await credentials();
        const id = crypto.randomUUID();
        return new Promise((resolve) => {
          seerrWaiting.set(id, resolve);
          window.MarqueeTV.seerr(id, JSON.stringify({ base, path, method, body }), c?.userToken || '');
        });
      }
      try {
        const c = await credentials();
        const r = await fetch('seerr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Plex-Token': c?.userToken || '' },
          body: JSON.stringify({ base, path, method, body }),
        });
        return r.ok ? await r.json() : { status: 0, text: '' };
      } catch {
        return { status: 0, text: '' };
      }
    },
    home: {
      async users() {
        const c = await credentials();
        if (!c?.userToken) return { users: [], current: null };
        const [home, me] = await Promise.all([
          fetchJson('https://clients.plex.tv/api/v2/home/users', { headers: plexHeaders(c.userToken) }),
          fetchJson('https://clients.plex.tv/api/v2/user', { headers: plexHeaders(c.userToken) }),
        ]);
        const users = (home.users || []).map((u) => ({ uuid: u.uuid, title: u.title, thumb: u.thumb, admin: !!u.admin, protected: !!u.protected, restricted: !!u.restricted }));
        return { users, current: me.uuid };
      },
      async switchTo(uuid, pin) {
        const c = await credentials();
        if (!c?.userToken) throw new Error('Sign in first.');
        const q = new URLSearchParams(pin ? { pin } : {}).toString();
        const r = await fetch(`https://clients.plex.tv/api/v2/home/users/${encodeURIComponent(uuid)}/switch${q ? `?${q}` : ''}`, { method: 'POST', headers: plexHeaders(c.userToken) });
        if (r.status === 401 || r.status === 403) throw new Error(pin ? 'That PIN is not correct.' : 'This user needs a PIN.');
        if (!r.ok) throw new Error(`plex.tv returned HTTP ${r.status}.`);
        const u = await r.json();
        const server = await discoverServer(u.authToken, c.server?.machineId);
        store.set('creds', { ...c, userToken: u.authToken, userUuid: u.uuid || uuid, serverToken: server.accessToken, server: server.info });
        return { title: u.title };
      },
    },
    // An iPhone can't put the page in full screen, only a video, in the system player.
    async fullscreen(on) {
      // The TV app is always full screen.
      if (TV) return true;
      const el = document.documentElement;
      const isOn = !!(document.fullscreenElement || document.webkitFullscreenElement);
      const want = on === undefined ? !isOn : !!on;
      if (want === isOn) return isOn;
      if (want) {
        if (el.requestFullscreen) await el.requestFullscreen().catch(noop);
        else document.querySelector('video')?.webkitEnterFullscreen?.();
      } else if (document.exitFullscreen && document.fullscreenElement) await document.exitFullscreen().catch(noop);
      return want;
    },
    onFullscreen(cb) {
      const f = () => cb(!!document.fullscreenElement);
      document.addEventListener('fullscreenchange', f);
      return () => document.removeEventListener('fullscreenchange', f);
    },
    setActiveStream: (urls) => (activeStream = Array.isArray(urls) ? urls : null),
    async keepAwake(on) {
      if (TV) return window.MarqueeTV.keepAwake(!!on);
      try {
        if (on && !wake && navigator.wakeLock) wake = await navigator.wakeLock.request('screen');
        else if (!on && wake) {
          await wake.release();
          wake = null;
        }
      } catch {
        wake = null;
      }
    },
    openExternal: async (url) => (TV ? window.MarqueeTV.openExternal(String(url)) : void window.open(url, '_blank', 'noopener')),
    companion: { enable: async () => ({ on: false, error: 'Not available in the web version.' }), state: noop, onCommand: off },
    updates: { check: async () => ({ available: false, web: true }), install: async () => {}, on: off },
    downloads: { choose: async () => null, start: async () => null, cancel: async () => {}, show: async () => {}, onUpdate: off },
    pip: { aspect: noop, move: noop, fullscreen: async () => {}, focusMain: noop, on: off },
  };
  if (IOS) document.documentElement.classList.add('ios');
  if (TV) document.documentElement.classList.add('tv');
  document.documentElement.classList.add('web');
})();
