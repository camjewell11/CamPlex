// Plays an offline copy: one MP4 file in a <video>, so none of the streaming code in player.js
// applies. Saves the resume point as it plays; the main process sends it to Plex later.
import { h, svg, clock, episodeCode } from '../util.js';
import { state } from '../app.js';
import { showMenu } from '../menu.js';
import { toVtt } from '../vtt.js';
import { layoutCue } from '../substyle.js';
import { loadOffline, offlineEntry, offlineEntries, fileUrl } from '../offline.js';

const SAVE_EVERY = 10000;

export async function renderOfflinePlayer(main, { id, params }) {
  await loadOffline();
  const e = offlineEntry(id);
  if (!e || e.state !== 'done') throw new Error('This title is not in your downloads.');
  const m = e.meta;
  const episodes = offlineEntries()
    .filter((x) => x.state === 'done' && m.grandparentRatingKey && x.meta.grandparentRatingKey === m.grandparentRatingKey)
    .sort((a, b) => a.meta.parentIndex - b.meta.parentIndex || a.meta.index - b.meta.index);
  const at = episodes.findIndex((x) => x.key === e.key);
  // Only the episode that directly follows, so a gap in the downloads doesn't skip the story.
  const near = (d) => {
    const x = at >= 0 ? episodes[at + d] : null;
    if (!x) return null;
    const same = x.meta.parentIndex === m.parentIndex && x.meta.index === m.index + d;
    const nextSeason = d === 1 && x.meta.parentIndex === m.parentIndex + 1 && x.meta.index === 1;
    return same || nextSeason || d === -1 ? x : null;
  };
  const next = near(1);
  const prev = near(-1);
  let total = (m.duration || 0) / 1000;

  const button = (icon, label, title, onclick, cls = 'ctl', size = 20) => h('button', { class: cls, 'aria-label': label, title, onclick }, svg(icon, size));
  const video = h('video', { class: 'player-video', src: fileUrl(e, 'video.mp4') });
  const goTo = (x) => location.replace(`#/offline/${x.key}`);
  const leave = () => (location.hash = '#/downloads');
  const toggle = () => (video.paused ? video.play().catch(() => {}) : video.pause());
  const seek = (t) => {
    video.currentTime = Math.max(0, Math.min(total - 0.5, t));
    draw();
  };

  const playBtn = button('play', 'Play', 'Play or pause (Space)', toggle, 'ctl big', 24);
  const muteBtn = button('volume', 'Mute', 'Mute (M)', () => (video.muted = !video.muted));
  const vol = h('input', { class: 'vol', type: 'range', min: 0, max: 1, step: 0.02, value: Number(localStorage.getItem('volume') ?? 1), 'aria-label': 'Volume' });
  const timeEl = h('span', { class: 'time' });
  const played = h('div', { class: 's-played' });
  const knob = h('div', { class: 's-knob' });
  const hoverTime = h('span');
  const preview = h('div', { class: 's-preview glass' }, hoverTime);
  const track = h('div', { class: 's-track' }, played);
  const scrub = h('div', { class: 'scrub', role: 'slider', tabindex: 0, 'aria-label': 'Seek', 'aria-valuemin': 0, 'aria-valuemax': Math.round(total) }, track, knob, preview);
  for (const k of total ? m.markers : [])
    track.append(h('span', { class: `s-marker ${k.type}`, style: { left: `${k.start / 10 / total}%`, width: `${(k.end - k.start) / 10 / total}%` } }));

  // ---------- subtitles ----------
  let subTrack = null;
  let subShown = null;
  async function showSub(s) {
    subShown = s;
    if (subTrack) {
      URL.revokeObjectURL(subTrack.src);
      subTrack.remove();
      subTrack = null;
    }
    if (!s) return;
    const text = await fetch(fileUrl(e, s.file)).then((r) => (r.ok ? r.text() : null));
    if (!text || subShown !== s) return;
    const el = h('track', { kind: 'subtitles', src: URL.createObjectURL(new Blob([toVtt(text, s.codec)], { type: 'text/vtt' })), srclang: s.lang, label: s.label, default: true });
    el.addEventListener('load', () => [...(el.track.cues || [])].forEach((c) => layoutCue(c, state.prefs?.subtitleStyle)));
    subTrack = el;
    video.append(el);
    el.track.mode = 'showing';
  }
  const subBtn = e.subs.length
    ? button('tracks', 'Subtitles', 'Subtitles (C)', () =>
        showMenu(subBtn, [{ label: 'Off', checked: !subShown, run: () => showSub(null) }, ...e.subs.map((s) => ({ label: s.label, checked: s === subShown, run: () => showSub(s) }))], { label: 'Subtitles' }),
      )
    : null;

  const skipBtn = h('button', { class: 'skip glass', hidden: true });
  const message = h('div', { class: 'p-message glass', hidden: true });
  const title = m.type === 'episode' ? [h('strong', {}, m.grandparentTitle), h('span', {}, `${episodeCode(m)} ${m.title}`)] : [h('strong', {}, m.title), h('span', {}, String(m.year || ''))];
  const top = h('div', { class: 'p-top' }, button('arrowLeft', 'Back to downloads', 'Back (Esc)', leave), h('div', { class: 'p-title' }, title));
  const bar = h(
    'div',
    { class: 'p-bar glass' },
    scrub,
    h(
      'div',
      { class: 'p-buttons' },
      h('div', { class: 'pb-side' }, muteBtn, vol, timeEl),
      h(
        'div',
        { class: 'pb-center' },
        prev ? button('prev', 'Previous episode', 'Previous episode', () => goTo(prev)) : null,
        button('back10', 'Back 10 seconds', 'Back 10 seconds (Left)', () => seek(video.currentTime - 10)),
        playBtn,
        button('fwd10', 'Forward 10 seconds', 'Forward 10 seconds (Right)', () => seek(video.currentTime + 10)),
        next ? button('next', 'Next episode', 'Next episode (N)', () => goTo(next)) : null,
      ),
      h('div', { class: 'pb-side end' }, subBtn, button('full', 'Full screen', 'Full screen (F)', () => window.marquee.fullscreen())),
    ),
  );
  const root = h('div', { class: 'player offline-player' }, video, top, skipBtn, message, bar);
  main.append(root);

  // ---------- drawing ----------
  function draw() {
    const t = video.currentTime;
    const pct = total ? Math.min(100, (100 * t) / total) : 0;
    played.style.width = `${pct}%`;
    knob.style.left = `${pct}%`;
    scrub.setAttribute('aria-valuenow', String(Math.round(t)));
    scrub.setAttribute('aria-valuetext', `${clock(t)} of ${clock(total)}`);
    timeEl.textContent = `${clock(t)} / ${clock(total)}`;
    const k = m.markers.find((x) => t * 1000 >= x.start && t * 1000 < x.end - 1000);
    skipBtn.hidden = !k;
    if (k) {
      const toNext = k.type === 'credits' && k.final && next;
      skipBtn.textContent = toNext ? 'Next episode' : k.type === 'credits' ? 'Skip credits' : 'Skip intro';
      skipBtn.onclick = () => (toNext ? goTo(next) : seek(k.end / 1000));
    }
  }
  let idleTimer = null;
  const wake = () => {
    root.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!video.paused && !bar.matches(':hover') && !document.querySelector('.menu')) root.classList.add('idle');
    }, 1500);
  };

  // ---------- resume point ----------
  let ready = false; // False until the resume seek is done, so 0:00 never replaces the saved point.
  let saved = -1;
  const save = () => {
    const t = Math.round(video.currentTime * 1000);
    if (!ready || t === saved) return Promise.resolve();
    saved = t;
    return window.marquee.offline.progress(e.key, t).catch((err) => console.error(err));
  };
  const saveTimer = setInterval(() => !video.paused && save(), SAVE_EVERY);

  video.addEventListener('loadedmetadata', () => {
    if (isFinite(video.duration)) total = video.duration;
    if (e.offset && !params.get('start') && e.offset / 1000 < total - 5) video.currentTime = e.offset / 1000;
    ready = true;
    draw();
    video.play().catch(() => {});
  });
  video.addEventListener('timeupdate', draw);
  video.addEventListener('play', () => {
    playBtn.replaceChildren(svg('pause', 24));
    playBtn.setAttribute('aria-label', 'Pause');
    window.marquee.keepAwake(true);
    wake();
  });
  video.addEventListener('pause', () => {
    playBtn.replaceChildren(svg('play', 24));
    playBtn.setAttribute('aria-label', 'Play');
    window.marquee.keepAwake(false);
    wake();
    save();
  });
  video.addEventListener('volumechange', () => {
    muteBtn.replaceChildren(svg(video.muted || !video.volume ? 'mute' : 'volume', 20));
    vol.value = video.muted ? 0 : video.volume;
  });
  video.addEventListener('ended', async () => {
    await save();
    if (!root.isConnected) return;
    if (next && state.prefs?.autoplayNext !== false) goTo(next);
    else leave();
  });
  video.addEventListener('error', () => {
    message.hidden = false;
    message.replaceChildren(h('strong', {}, 'This copy could not play'), h('p', {}, `${video.error?.message || 'Unknown error'}. Remove the download, and then download it again.`));
  });
  video.volume = Number(vol.value);
  vol.oninput = () => {
    video.volume = Number(vol.value);
    video.muted = false;
    localStorage.setItem('volume', vol.value);
  };

  // ---------- pointer and keys ----------
  const timeAt = (ev) => {
    const r = scrub.getBoundingClientRect();
    return Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * total;
  };
  scrub.addEventListener('pointerdown', (ev) => {
    scrub.setPointerCapture(ev.pointerId);
    seek(timeAt(ev));
  });
  scrub.addEventListener('pointermove', (ev) => {
    const t = timeAt(ev);
    hoverTime.textContent = clock(t);
    preview.style.left = `${(100 * t) / (total || 1)}%`;
    preview.classList.add('show');
    if (scrub.hasPointerCapture(ev.pointerId)) seek(t);
  });
  scrub.addEventListener('pointerleave', () => preview.classList.remove('show'));
  video.addEventListener('click', toggle);
  video.addEventListener('dblclick', () => window.marquee.fullscreen());
  root.addEventListener('mousemove', wake);
  const onKey = (ev) => {
    if (ev.ctrlKey || ev.altKey || ev.metaKey || document.querySelector('.menu, .dialog')) return;
    const key = ev.key.toLowerCase();
    const inControl = ev.target.closest?.('button, input');
    const run = {
      ' ': inControl ? null : toggle,
      k: toggle,
      arrowleft: ev.target === vol ? null : () => seek(video.currentTime - 10),
      arrowright: ev.target === vol ? null : () => seek(video.currentTime + 10),
      arrowup: () => ((video.volume = Math.min(1, video.volume + 0.05)), localStorage.setItem('volume', String(video.volume))),
      arrowdown: () => ((video.volume = Math.max(0, video.volume - 0.05)), localStorage.setItem('volume', String(video.volume))),
      m: () => (video.muted = !video.muted),
      f: () => window.marquee.fullscreen(),
      c: subBtn ? () => subBtn.click() : null,
      n: next ? () => goTo(next) : null,
      escape: () => (document.body.classList.contains('fullscreen') ? window.marquee.fullscreen(false) : leave()),
    }[key];
    if (!run) return;
    ev.preventDefault();
    run();
    wake();
  };
  document.addEventListener('keydown', onKey);

  const wasFull = document.body.classList.contains('fullscreen');
  const openFull = !!state.prefs?.fullscreenPlayer && !wasFull;
  if (openFull) window.marquee.fullscreen(true);
  showSub(e.subs.find((s) => s.on) || null).catch((err) => console.error(err));
  draw();
  wake();

  return () => {
    clearInterval(saveTimer);
    clearTimeout(idleTimer);
    document.removeEventListener('keydown', onKey);
    const last = save();
    ready = false;
    video.pause();
    showSub(null);
    video.removeAttribute('src');
    video.load();
    window.marquee.keepAwake(false);
    if (openFull && !location.hash.startsWith('#/offline/')) window.marquee.fullscreen(false);
    last.then(() => window.marquee.offline.sync()).catch(() => {});
    root.remove();
  };
}
