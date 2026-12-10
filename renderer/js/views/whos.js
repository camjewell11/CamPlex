// "Who's watching?": the Plex Home users, shown when the TV app opens (and when it comes back after
// a long time away). Picking someone other than the current user switches to them, with their PIN
// if they have one, and reloads. Picking the current user carries on. Resolves when the page can load.
import { h, svg } from '../util.js';

export function renderWhosWatching(el, users, current) {
  return new Promise((resolve) => {
    const status = h('p', { class: 'muted whos-status', role: 'status' });

    async function pick(u) {
      if (u.uuid === current) return resolve();
      if (u.protected) return askPin(u);
      await switchTo(u);
    }

    async function switchTo(u, pin) {
      status.textContent = `Switching to ${u.title}.`;
      try {
        await window.marquee.home.switchTo(u.uuid, pin);
        sessionStorage.setItem('marquee.picked', '1');
        location.hash = '#/home';
        location.reload();
        return true;
      } catch (e) {
        status.textContent = String(e.message || e);
        return false;
      }
    }

    const cards = users.map((u) =>
      h(
        'button',
        { class: `whos-user${u.uuid === current ? ' current' : ''}`, 'data-uuid': u.uuid, onclick: () => pick(u) },
        u.thumb ? h('img', { src: u.thumb, alt: '', class: 'whos-avatar' }) : h('span', { class: 'whos-avatar' }, (u.title || '?').slice(0, 1).toUpperCase()),
        h('span', { class: 'whos-name' }, u.title, u.protected ? svg('lock', 18) : null),
      ),
    );
    const screen = h('main', { class: 'whos' }, h('h1', {}, "Who's watching?"), h('div', { class: 'whos-users' }, cards), status);
    el.replaceChildren(screen);
    (cards[users.findIndex((u) => u.uuid === current)] || cards[0])?.focus();

    // A number pad for the PIN, so the remote doesn't need the on-screen keyboard.
    // The number keys on a remote or keyboard work too.
    function askPin(u) {
      let pin = '';
      const dots = h('div', { class: 'pin-dots', 'aria-label': 'PIN' }, [0, 1, 2, 3].map(() => h('span')));
      const msg = h('p', { class: 'muted', role: 'status' }, `Enter the PIN for ${u.title}.`);
      const show = () => dots.querySelectorAll('span').forEach((d, i) => d.classList.toggle('on', i < pin.length));
      const close = () => {
        document.removeEventListener('keydown', onKey, true);
        pad.remove();
        screen.classList.remove('pin-open');
        screen.querySelector(`[data-uuid="${u.uuid}"]`)?.focus();
      };
      const add = async (d) => {
        if (pin.length >= 4) return;
        pin += d;
        show();
        if (pin.length < 4) return;
        msg.textContent = `Switching to ${u.title}.`;
        if (await switchTo(u, pin)) return;
        msg.textContent = status.textContent || 'That PIN is not correct.';
        status.textContent = '';
        pin = '';
        show();
        dots.classList.remove('shake');
        void dots.offsetWidth;
        dots.classList.add('shake');
      };
      const del = () => {
        pin = pin.slice(0, -1);
        show();
      };
      const key = (label, run, extra = {}) => h('button', { class: 'pin-key', onclick: run, ...extra }, label);
      const keys = h(
        'div',
        { class: 'pin-keys' },
        ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, () => add(d))),
        key('Cancel', close, { class: 'pin-key small' }),
        key('0', () => add('0')),
        key(svg('arrowLeft', 22), del, { 'aria-label': 'Delete' }),
      );
      const onKey = (e) => {
        if (/^[0-9]$/.test(e.key)) add(e.key);
        else if (e.key === 'Backspace') del();
        else if (e.key === 'Escape') close();
        else return;
        e.preventDefault();
        e.stopPropagation();
      };
      document.addEventListener('keydown', onKey, true);
      const pad = h('div', { class: 'pin-pad glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': `PIN for ${u.title}` }, h('h2', {}, u.title), msg, dots, keys);
      screen.append(pad);
      screen.classList.add('pin-open');
      keys.querySelector('.pin-key')?.focus();
    }
  });
}
