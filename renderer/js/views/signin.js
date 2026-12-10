// Sign-in: links this app to a Plex account through plex.tv, then finds the server.
import { h } from '../util.js';

export function renderSignIn(el, onDone, error) {
  const web = window.marquee.web;
  const tv = !!window.marquee.tv;
  const status = h('p', { class: 'muted', role: 'status' }, tv ? 'Marquee shows a code. Enter it at plex.tv/link on your phone or computer.' : web ? 'Sign in on plex.tv. It sends you back here when you finish.' : 'Marquee opens plex.tv in your browser. Sign in there, and this window continues on its own.');
  if (error) status.textContent = error;
  const start = h('button', { class: 'button primary' }, 'Sign in with Plex');
  const cancel = h('button', { class: 'button glass', hidden: true }, 'Cancel');
  // The TV's link code, shown large so it reads from across the room.
  const code = h('p', { class: 'signin-code', hidden: true, 'aria-live': 'polite' });
  const onStatus = (s) => {
    if (s.code) {
      code.textContent = s.code;
      code.hidden = false;
    }
    status.textContent = s.text;
  };

  start.addEventListener('click', async () => {
    start.disabled = true;
    cancel.hidden = false;
    // A disabled button loses focus; on a TV remote, focus must land somewhere.
    if (tv) cancel.focus();
    status.textContent = tv ? 'Getting a code from plex.tv.' : web ? 'Opening plex.tv.' : 'Waiting for you to approve Marquee on plex.tv.';
    try {
      const server = await window.marquee.auth.start(onStatus);
      status.textContent = `Connected to ${server.name}.`;
      onDone(server);
    } catch (e) {
      status.textContent = e.message || String(e);
      code.hidden = true;
      start.disabled = false;
      cancel.hidden = true;
      if (tv) start.focus();
    }
  });
  cancel.addEventListener('click', async () => {
    await window.marquee.auth.cancel();
    status.textContent = 'Sign-in canceled.';
    code.hidden = true;
    start.disabled = false;
    cancel.hidden = true;
    if (tv) start.focus();
  });

  el.replaceChildren(
    h(
      'main',
      { class: 'signin' },
      h(
        'div',
        { class: 'signin-card glass' },
        h('span', { class: 'wordmark large' }, 'Marquee'),
        h('h1', {}, 'Your Plex library, in a new light'),
        h('p', {}, tv ? 'Sign in with the Plex account that owns or shares your server. Marquee shows a code; enter it at plex.tv/link on your phone or computer. Marquee stores the sign-in on this TV.' : web ? 'Sign in with the Plex account that owns or shares your server. plex.tv opens, then brings you back here. Marquee stores the sign-in in this browser.' : `Sign in with the Plex account that owns or shares your server. Marquee stores the sign-in on this computer, encrypted with your ${window.marquee.platform === 'darwin' ? 'macOS keychain' : 'Windows account'}.`),
        h('div', { class: 'actions' }, start, cancel),
        code,
        status,
      ),
    ),
  );
}
