// Serves the web build (npm run web) on 127.0.0.1 for `tailscale serve` to proxy over HTTPS.
// Usage: node scripts/web-serve.mjs [folder] [port]   (defaults C:\MarqueeWeb and 18451)
// tailscale serve --bg --https=18450 http://127.0.0.1:18451
//
// It also relays Seerr calls (POST /seerr), because Seerr doesn't allow requests from other web
// origins. It works like main.js seerrCall: it signs in to Seerr with the caller's own Plex token
// (X-Plex-Token header) and keeps the session cookie in memory. Only the Seerr addresses in
// MARQUEE_SEERR (comma-separated; default https://overseerr.camjewell.com) are allowed, so the
// relay never sends a token anywhere else.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { join, extname, resolve, sep } from 'node:path';

const dir = resolve(process.argv[2] || 'C:\\MarqueeWeb');
const port = Number(process.argv[3] || 18451);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const SEERR_BASES = new Set((process.env.MARQUEE_SEERR || 'https://overseerr.camjewell.com').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean));
const SEERR_POSTS = new Set(['/api/v1/request', '/api/v1/issue']);
const seerrCookies = new Map(); // "<base>|<sha256 of token>" -> cookie

async function seerrLogin(base, userToken) {
  const r = await fetch(`${base}/api/v1/auth/plex`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ authToken: userToken }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    return { error: body?.message || `HTTP ${r.status}` };
  }
  const cookie = r.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return cookie ? { cookie } : { error: 'Seerr did not return a session.' };
}

async function seerrCall({ base, path: apiPath, method = 'GET', body }, userToken) {
  base = String(base || '').replace(/\/+$/, '');
  if (!SEERR_BASES.has(base)) return { status: 400, text: JSON.stringify({ message: 'The web version only reaches the Seerr address it was set up with.' }) };
  if (typeof apiPath !== 'string' || !/^\/api\/v1\/[\w/?=&.-]+$/.test(apiPath)) return { status: 400, text: JSON.stringify({ message: 'Not a Seerr API path.' }) };
  if (method !== 'GET' && !(method === 'POST' && SEERR_POSTS.has(apiPath))) return { status: 400, text: JSON.stringify({ message: 'Marquee can only read Seerr, request, and report issues.' }) };
  if (!userToken) return { status: 401, text: '' };
  const key = `${base}|${createHash('sha256').update(userToken).digest('hex')}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!seerrCookies.has(key)) {
      const login = await seerrLogin(base, userToken);
      if (login.error) return { status: 401, signin: true, error: login.error, text: '' };
      seerrCookies.set(key, login.cookie);
    }
    const headers = { Accept: 'application/json', Cookie: seerrCookies.get(key) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + apiPath, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    if ((r.status === 401 || r.status === 403) && attempt === 0) {
      seerrCookies.delete(key);
      continue;
    }
    return { status: r.status, text: await r.text() };
  }
}

function relaySeerr(req, res) {
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', (c) => {
    raw += c;
    if (raw.length > 64 * 1024) req.destroy();
  });
  req.on('end', async () => {
    let out;
    try {
      out = await seerrCall(JSON.parse(raw), req.headers['x-plex-token']);
    } catch (e) {
      out = { status: 502, text: JSON.stringify({ message: `Seerr could not be reached: ${e.message}` }) };
    }
    const json = JSON.stringify(out);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(json);
  });
}

http
  .createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/seerr') return relaySeerr(req, res);
    let path;
    try {
      path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (path.endsWith('/')) path += 'index.html';
    const file = resolve(join(dir, path));
    if (file !== dir && !file.startsWith(dir + sep)) return res.writeHead(403).end();
    let st;
    try {
      st = statSync(file);
    } catch {
      return res.writeHead(404).end();
    }
    if (!st.isFile()) return res.writeHead(404).end();
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
      'Content-Length': st.size,
      // Always revalidate, so a new build shows up on the next load.
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  })
  .listen(port, '127.0.0.1', () => console.log(`Serving ${dir} on http://127.0.0.1:${port}`));
