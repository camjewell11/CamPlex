// Marquee on Android TV: moves focus with the remote's arrows (spatial navigation), opens with
// OK, opens a card's menu with a long press of OK, and handles Back (MainActivity calls
// window.__tvBack). scripts/tv.mjs adds this file to the web build for the TV app only.
(() => {
  if (!window.MarqueeTV) return;

  const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
  // Hover-only extras: the card's More button (long press OK instead) and the row scroll arrows.
  const SKIP = '.card-more, .nudge';
  const MODAL = '.menu, [role=dialog], [aria-modal=true]';
  const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

  const isPlayer = () => location.hash.startsWith('#/play');
  const player = () => document.querySelector('.player:not(.mini)') || document.querySelector('.player');

  function shown(el) {
    if (el.closest('[hidden], [inert]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (el.checkVisibility) return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.opacity !== '0';
  }

  // Where focus may go: the open menu or dialog, else the player, else the page.
  function scope() {
    const modals = [...document.querySelectorAll(MODAL)].filter(shown);
    if (modals.length) return modals[modals.length - 1];
    if (isPlayer()) return player() || document.body;
    return document.body;
  }

  function candidates(root) {
    return [...root.querySelectorAll(FOCUSABLE)].filter((el) => !el.matches(SKIP) && shown(el));
  }

  function rectOf(el) {
    // A card's focus ring is around its art, so measure the whole card.
    return el.getBoundingClientRect();
  }

  function focusEl(el) {
    if (!el) return false;
    el.focus({ preventScroll: true });
    const r = el.getBoundingClientRect();
    const bar = document.querySelector('.topnav, header')?.getBoundingClientRect().bottom || 0;
    const block = r.top < bar + 8 || r.bottom > innerHeight - 8 ? 'center' : 'nearest';
    el.scrollIntoView({ block, inline: 'nearest', behavior: 'smooth' });
    return true;
  }

  // The first thing on a page: top-most, then left-most, skipping the navigation bar when the
  // page has anything else.
  function first(root = scope()) {
    const all = candidates(root);
    const inMain = all.filter((el) => !el.closest('nav, .topnav, header'));
    const list = inMain.length ? inMain : all;
    list.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return Math.round(ra.top / 24) - Math.round(rb.top / 24) || ra.left - rb.left;
    });
    return list[0] || null;
  }

  function move(dir) {
    const root = scope();
    const cur = document.activeElement;
    if (!cur || cur === document.body || !root.contains(cur) || !shown(cur)) return focusEl(first(root));
    const a = rectOf(cur);
    const ax = a.left + a.width / 2;
    const ay = a.top + a.height / 2;
    let best = null;
    let bestScore = Infinity;
    for (const el of candidates(root)) {
      if (el === cur || el.contains(cur) || cur.contains(el)) continue;
      const b = rectOf(el);
      const bx = b.left + b.width / 2;
      const by = b.top + b.height / 2;
      let gap;
      let ortho;
      let center;
      if (dir === 'left' || dir === 'right') {
        if (dir === 'right' ? bx <= ax + 1 : bx >= ax - 1) continue;
        gap = Math.max(0, dir === 'right' ? b.left - a.right : a.left - b.right);
        ortho = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom));
        center = Math.abs(by - ay);
      } else {
        if (dir === 'down' ? by <= ay + 1 : by >= ay - 1) continue;
        gap = Math.max(0, dir === 'down' ? b.top - a.bottom : a.top - b.bottom);
        ortho = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right));
        center = Math.abs(bx - ax);
      }
      // Stay in the same row or column when there's anything there.
      const score = gap + ortho * 4 + center * 0.2;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best ? focusEl(best) : false;
  }

  function key(target, k, opts = {}) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
  }

  // ---------- the player ----------
  // With the controls hidden, Left and Right seek (player.js) and OK pauses. Up or Down shows the
  // controls and puts focus on Play; then the arrows move between the controls.
  function wakePlayer() {
    const p = player();
    p?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    return p;
  }
  function playerKey(e) {
    const p = wakePlayer();
    if (!p) return false;
    const cur = document.activeElement;
    const inControls = cur && cur !== document.body && p.contains(cur) && !p.classList.contains('idle');
    const dir = ARROWS[e.key];
    if (dir) {
      if (cur?.type === 'range' && (dir === 'left' || dir === 'right')) return false;
      if (inControls) {
        if (!move(dir) && dir === 'down') cur.blur();
        return true;
      }
      if (cur && cur !== document.body) cur.blur();
      if (dir === 'up' || dir === 'down') return focusEl(p.querySelector('.ctl.big') || first(p));
      return false; // player.js seeks
    }
    if (e.key === 'Enter' && !inControls) {
      key(document, ' ');
      return true;
    }
    return false;
  }

  // ---------- keys ----------
  const MEDIA = { MediaPlayPause: ' ', MediaPlay: ' ', MediaPause: ' ', MediaFastForward: 'l', MediaRewind: 'j', MediaTrackNext: 'n', MediaStop: 'x' };
  let held = null; // the element OK went down on, and whether a long press already fired

  document.addEventListener(
    'keydown',
    (e) => {
      if (MEDIA[e.key]) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.key === 'MediaPause' && document.querySelector('video')?.paused) return;
        if (e.key === 'MediaPlay' && document.querySelector('video') && !document.querySelector('video').paused) return;
        key(document, MEDIA[e.key]);
        return;
      }
      const t = document.activeElement;
      const typing = t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !['range', 'radio', 'checkbox', 'button', 'submit'].includes(t.type)));

      // A menu or dialog took over: bring focus into it.
      const root = scope();
      if (root !== document.body && !isPlayer() && (!t || !root.contains(t)) && (ARROWS[e.key] || e.key === 'Enter')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        focusEl(first(root));
        return;
      }

      if (isPlayer() && !document.querySelector(MODAL) && playerKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (isPlayer() && ARROWS[e.key] && !scope().contains(document.activeElement)) return;

      const dir = ARROWS[e.key];
      if (dir) {
        if (typing && (dir === 'left' || dir === 'right')) {
          const atStart = t.selectionStart === 0 && t.selectionEnd === 0;
          const atEnd = t.selectionStart === t.value.length;
          if ((dir === 'left' && !atStart) || (dir === 'right' && !atEnd)) return;
        }
        if (t?.type === 'range' && (dir === 'left' || dir === 'right')) return;
        // menu.js moves through a menu's items with Up and Down itself.
        if (t?.closest('.menu') && (dir === 'up' || dir === 'down')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        move(dir);
        return;
      }

      if (e.key === 'Enter' && !typing && t && t !== document.body) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) held = { el: t, long: false };
        else if (held && !held.long && held.el === t) {
          // Long press: the card's menu (the right-click menu on a computer).
          held.long = true;
          const r = t.getBoundingClientRect();
          t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
          setTimeout(() => focusEl(first(scope())), 50);
        }
      }
    },
    true,
  );

  document.addEventListener(
    'keyup',
    (e) => {
      if (e.key !== 'Enter' || !held) return;
      const h = held;
      held = null;
      e.preventDefault();
      if (!h.long && h.el === document.activeElement) h.el.click();
    },
    true,
  );

  // ---------- Back ----------
  window.__tvBack = () => {
    const open = [...document.querySelectorAll(MODAL)].filter(shown).pop();
    if (open) {
      key(open.contains(document.activeElement) ? document.activeElement : open, 'Escape');
      return true;
    }
    if (document.body.classList.contains('nav-open')) {
      document.querySelector('.navmenu')?.click();
      return true;
    }
    const t = document.activeElement;
    if (t && t.tagName === 'INPUT' && t.type !== 'range') {
      t.blur();
      return true;
    }
    if (isPlayer()) {
      const p = player();
      if (p && [...p.querySelectorAll('.p-panel, .p-stats')].some((x) => !x.hidden)) key(document, 'Escape');
      else key(document, 'x');
      return true;
    }
    const hash = location.hash.split('?')[0];
    if (!hash || hash === '#/' || hash === '#/home') return false;
    if (history.length > 1) history.back();
    else location.hash = '#/home';
    return true;
  };

  // A TV usually has no browser to open a link in, so show the address.
  window.__tvNoBrowser = (url) => {
    const note = document.createElement('div');
    note.className = 'tv-note glass';
    note.textContent = `Open this address on your phone or computer: ${url}`;
    document.body.append(note);
    setTimeout(() => note.remove(), 8000);
  };

  // ---------- focus after a page change ----------
  // Pages render after the route changes, sometimes after a server request, so wait for content.
  let settle = 0;
  function settleFocus() {
    const attempt = ++settle;
    let tries = 0;
    const tick = () => {
      if (attempt !== settle) return;
      const t = document.activeElement;
      if (t && t !== document.body && t.isConnected && shown(t)) return;
      if (isPlayer()) return;
      const el = first();
      if (el) focusEl(el);
      else if (++tries < 30) setTimeout(tick, 150);
    };
    setTimeout(tick, 200);
  }
  addEventListener('hashchange', settleFocus);
  addEventListener('load', settleFocus);
  // When the focused element goes away (a row reloads, a menu closes), focus the nearest thing again.
  new MutationObserver(() => {
    const t = document.activeElement;
    if ((!t || t === document.body) && !isPlayer()) settleFocus();
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
