// Car Thing shim, injected by the bridge into the panel's <head> (a classic script, so it runs before the panel's
// modules). It does what the Android shell did, and adds the Car Thing's knob and buttons:
//
//   window.Android      a stand-in for the Android bridge (route, version; the rest is not on a Car Thing)
//   live stream         reads /agent/api/stream and feeds window.onAgentStream, so the panel does not have to poll
//   window.carThing     knob and buttons: turn(±1), press(), back(held), button(1–4), next()
//
// Car Thing inputs (the kiosk's Chromium sees them as):
//   knob turn       wheel events (REL_HWHEEL → deltaX; deltaY is taken too)
//   knob press      Enter
//   back button     Escape (held ≥ holdMs = home)
//   buttons 1–4     the keys 1–4
//   m button        the key m (next page)
(() => {
  'use strict';
  if (window.carThing) return;

  // ------------------------------------------------------------------ Car Thing mode and readout (before the panel loads)
  // The bridge sets data-lite / data-hud on this script tag; ?lite=0|1 and ?hud=0|1 in the page URL override them.
  const tag = document.currentScript;
  const params = new URLSearchParams(location.search);
  const flag = (name) => (params.has(name) ? params.get(name) !== '0' : tag?.dataset[name] === '1');
  const lite = flag('lite');
  if (lite) document.documentElement.classList.add('lite');
  if (flag('hud')) window.addEventListener('DOMContentLoaded', startHud);

  /** Frame rate, JavaScript memory, elements on the page and the longest stall, in a corner. */
  function startHud() {
    const el = document.createElement('div');
    el.id = 'ctHud';
    el.style.cssText = 'position:fixed;right:4px;top:4px;z-index:100000;pointer-events:none;font:11px/1.35 ui-monospace,monospace;'
      + 'color:#9ef59e;background:rgba(0,0,0,.72);padding:3px 6px;border-radius:6px;white-space:pre';
    document.body.appendChild(el);
    let frames = 0, worst = 0, last = performance.now(), windowStart = last;
    const frame = (t) => {
      frames++;
      worst = Math.max(worst, t - last);
      last = t;
      if (t - windowStart >= 1000) {
        const mem = performance.memory ? (performance.memory.usedJSHeapSize / 1048576).toFixed(1) + ' MB' : 'n/a';
        el.textContent = `${Math.round((frames * 1000) / (t - windowStart))} fps  worst ${Math.round(worst)} ms\n`
          + `heap ${mem}  nodes ${document.getElementsByTagName('*').length}\n${lite ? 'Car Thing mode' : 'full effects'}`;
        frames = 0; worst = 0; windowStart = t;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  const API = '/agent/api';
  const HEADERS = { 'X-ThingPanel-Panel': '1' };
  let settings = { knob: 'volume', macros: [], holdMs: 600, selectTimeoutMs: 10000 };
  let version = '';

  fetch('/bridge/config.json', { cache: 'no-store' }).then((r) => r.json()).then((c) => {
    settings = { ...settings, ...(c.input || {}) };
    version = c.version || '';
  }).catch(() => {});

  // ------------------------------------------------------------------ window.Android stand-in
  // Only what makes sense on a Car Thing; the panel checks for each method and skips the missing ones
  // (battery, vibration, sensors, brightness, orientation, pinning, paired-computer switching).
  let route = 'none';
  window.Android = {
    transport: () => route,
    version: () => version,
    sensors: () => '{}',
    haptic: () => {},
  };

  const post = (path) => fetch(API + path, { method: 'POST', headers: HEADERS }).then((r) => (r.ok ? r.json().catch(() => null) : Promise.reject(new Error(String(r.status)))));

  // ------------------------------------------------------------------ live stream (server-sent events)
  const deliver = (event, data) => { try { window.onAgentStream && window.onAgentStream(event, data); } catch (_) {} };

  async function streamLoop() {
    for (;;) {
      let opened = false;
      try {
        const r = await fetch(API + '/stream', { headers: HEADERS, cache: 'no-store' });
        if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
        opened = true;
        route = 'usb';
        deliver('open', '{"route":"usb"}');
        const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '', event = 'message', data = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).replace(/\r$/, '');
            buf = buf.slice(nl + 1);
            if (line === '') { if (data) deliver(event, data); event = 'message'; data = ''; }
            else if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).replace(/^ /, '');
          }
        }
      } catch (_) { /* offline: the panel polls meanwhile */ }
      if (opened) deliver('close', '{}');
      route = 'none';
      await new Promise((res) => setTimeout(res, opened ? 300 : 2000));
    }
  }
  // TextDecoderStream is in every Chromium the kiosk can run; without it the panel just polls.
  if (typeof TextDecoderStream === 'function') streamLoop();

  // ------------------------------------------------------------------ knob and buttons
  // Modes: idle (knob = volume, or = highlight in "focus" mode) → select (knob moves the highlight, press activates)
  //        → adjust (a slider is grabbed: knob changes it, press or back lets go).
  let mode = 'idle';
  let focusIdx = -1;
  let focusEl = null;
  let idleTimer = 0;

  const css = document.createElement('style');
  css.textContent = `
    .ct-focus { outline: 3px solid #1ed760 !important; outline-offset: 2px; border-radius: 10px; }
    .ct-adjust { outline: 3px solid #f5a623 !important; outline-offset: 2px; border-radius: 10px; }
    #ctOsd { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 99999; pointer-events: none;
      background: rgba(0,0,0,.78); color: #fff; font: 600 20px/1.2 system-ui, sans-serif; padding: 10px 18px; border-radius: 14px;
      display: flex; align-items: center; gap: 12px; opacity: 0; transition: opacity .18s; }
    #ctOsd.on { opacity: 1; }
    #ctOsd .bar { width: 180px; height: 8px; border-radius: 4px; background: rgba(255,255,255,.25); overflow: hidden; }
    #ctOsd .bar i { display: block; height: 100%; background: #1ed760; }`;
  document.head.appendChild(css);

  let osdTimer = 0;
  function osd(text, pct) {
    let el = document.getElementById('ctOsd');
    if (!el) { el = document.createElement('div'); el.id = 'ctOsd'; document.body.appendChild(el); }
    el.replaceChildren();
    const label = document.createElement('span');
    label.textContent = text;
    el.appendChild(label);
    if (typeof pct === 'number') {
      const bar = document.createElement('span'); bar.className = 'bar';
      const fill = document.createElement('i'); fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
      bar.appendChild(fill); el.appendChild(bar);
    }
    el.classList.add('on');
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => el.classList.remove('on'), 1200);
  }

  const pager = () => document.getElementById('pager');
  const pageCount = () => pager()?.querySelectorAll(':scope > section.page').length || 0;
  const pageIndex = () => { const p = pager(); return p ? Math.round(p.scrollLeft / Math.max(1, window.innerWidth)) : 0; };
  function currentPage() {
    // an open layer (overview, process sheet, approval prompt) takes the knob before the page under it
    for (const id of ['approval', 'pSheet', 'overview']) {
      const el = document.getElementById(id);
      if (el && !el.hidden) return el;
    }
    return pager()?.querySelectorAll(':scope > section.page')[pageIndex()] || document.body;
  }

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4 && r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight
      && getComputedStyle(el).visibility !== 'hidden';
  };
  const CANDIDATES = 'button:not([disabled]), input[type="range"], input[type="checkbox"], select, a[href], [role="button"], [role="slider"], [tabindex]:not([tabindex="-1"])';
  function targets() {
    const root = currentPage();
    let list = [...root.querySelectorAll(CANDIDATES)].filter(visible);
    if (!list.length) list = [...root.querySelectorAll('.w')].filter(visible); // widgets with tap handlers on the card
    // reading order: rows top to bottom, then left to right
    return list.sort((a, b) => {
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return Math.abs(ra.top - rb.top) > 12 ? ra.top - rb.top : ra.left - rb.left;
    });
  }

  function setFocus(el) {
    focusEl?.classList.remove('ct-focus', 'ct-adjust');
    focusEl = el;
    if (el) {
      el.classList.add(mode === 'adjust' ? 'ct-adjust' : 'ct-focus');
      el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }

  function leave() {
    mode = 'idle';
    focusIdx = -1;
    setFocus(null);
    clearTimeout(idleTimer);
  }

  function touchTimer() {
    clearTimeout(idleTimer);
    if (mode !== 'idle') idleTimer = setTimeout(leave, settings.selectTimeoutMs);
  }

  function moveFocus(d) {
    const list = targets();
    if (!list.length) { leave(); return; }
    const at = focusEl ? list.indexOf(focusEl) : -1;
    focusIdx = at < 0 ? (d > 0 ? 0 : list.length - 1) : (at + d + list.length) % list.length;
    mode = 'select';
    setFocus(list[focusIdx]);
  }

  /** The panel wakes from dim / night screen on a pointerdown; knob and buttons should do the same. */
  function wake() {
    document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  }

  function adjust(d) {
    const el = focusEl;
    if (!el) return;
    if (el.matches('input[type="range"]')) {
      const step = Number(el.step) || 1;
      const span = (Number(el.max) || 100) - (Number(el.min) || 0);
      const by = Math.max(step, Math.round(span / 50 / step) * step); // ~50 detents end to end
      el.value = String(Number(el.value) + d * by);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      // scrolling lists and widgets with their own wheel handling
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: d * 60, deltaX: 0, bubbles: true, cancelable: true }));
    }
  }

  let volBusy = false, volPending = 0;
  async function volume(d) {
    volPending += d;
    if (volBusy) return;
    volBusy = true;
    try {
      while (volPending !== 0) {
        const dir = Math.sign(volPending);
        volPending -= dir;
        const a = await post('/volume?op=' + (dir > 0 ? 'up' : 'down'));
        if (a && typeof a.volume === 'number') osd(a.muted ? 'Muted' : 'Volume ' + Math.round(a.volume) + '%', a.volume);
      }
    } catch (_) {
      volPending = 0;
      osd('Computer offline');
    } finally { volBusy = false; }
  }

  function activate(el) {
    if (el.matches('input[type="range"], [role="slider"]') || (el.classList.contains('w') && el.querySelector('input[type="range"]'))) {
      if (el.classList.contains('w')) setFocus(el.querySelector('input[type="range"]'));
      mode = 'adjust';
      setFocus(focusEl);
      return;
    }
    if (el.matches('input[type="checkbox"]')) { el.click(); return; }
    if (el.classList.contains('w')) {
      // a card without its own button: tap its middle
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || el;
      hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      hit.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      hit.click();
      return;
    }
    el.click();
  }

  let shortcutsCache = null;
  async function macroId(n) {
    if (settings.macros?.[n - 1]) return settings.macros[n - 1];
    if (!shortcutsCache) {
      try {
        const r = await fetch(API + '/config', { headers: HEADERS, cache: 'no-store' });
        const c = await r.json();
        shortcutsCache = (c.shortcuts || c.config?.shortcuts || []).map((s) => s.id).filter(Boolean);
      } catch (_) { return null; }
      setTimeout(() => { shortcutsCache = null; }, 60_000);
    }
    return shortcutsCache[n - 1] || null;
  }

  function goPage(i) {
    const p = pager();
    const n = pageCount();
    if (!p || !n) return;
    i = ((i % n) + n) % n;
    p.scrollTo({ left: i * window.innerWidth, behavior: 'smooth' });
  }

  const carThing = {
    turn(d) {
      d = d > 0 ? 1 : -1;
      wake();
      if (mode === 'adjust') adjust(d);
      else if (mode === 'select' || settings.knob === 'focus') moveFocus(d);
      else volume(d);
      touchTimer();
    },
    press() {
      wake();
      if (mode === 'adjust') { mode = 'select'; setFocus(focusEl); }
      else if (mode === 'select' && focusEl && document.contains(focusEl)) activate(focusEl);
      else moveFocus(1);
      touchTimer();
    },
    back(held) {
      wake();
      if (mode === 'adjust') { mode = 'select'; setFocus(focusEl); touchTimer(); return; }
      if (mode === 'select' && !held) { leave(); return; }
      leave();
      if (held) { window.onAndroidBack && window.onAndroidBack(); return; }
      // close an open layer first, as the Android back key did; otherwise go one page back
      const layered = ['pSheet', 'overview'].some((id) => { const el = document.getElementById(id); return el && !el.hidden; });
      if (layered) window.onAndroidBack && window.onAndroidBack();
      else window.onAndroidKey && window.onAndroidKey('prev');
    },
    next() { wake(); leave(); window.onAndroidKey && window.onAndroidKey('next'); },
    async button(n) {
      wake();
      const id = await macroId(n);
      if (id) {
        try { await post('/run/' + encodeURIComponent(id)); osd('▶ ' + id); } catch (_) { osd('Shortcut failed'); }
      } else {
        leave();
        goPage(n - 1); // no shortcuts set: buttons 1–4 jump to pages 1–4
      }
    },
    get mode() { return mode; },
  };
  window.carThing = carThing;

  // keys: capture on window, before the panel's own document listener (which would toggle the overview on Escape)
  const held = new Map();
  window.addEventListener('keydown', (e) => {
    const k = e.key;
    if (!['Escape', 'Enter', 'm', 'M', '1', '2', '3', '4'].includes(k)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (k === 'Escape') { held.set(k, Date.now()); return; } // decided on keyup: short = back, long = home
    if (k === 'Enter') carThing.press();
    else if (k === 'm' || k === 'M') carThing.next();
    else carThing.button(Number(k));
  }, true);
  window.addEventListener('keyup', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const t = held.get('Escape');
    held.delete('Escape');
    if (t !== undefined) carThing.back(Date.now() - t >= settings.holdMs);
  }, true);

  // the knob: real wheel events only (the shim's own synthetic ones pass through to the widgets)
  let acc = 0, accAt = 0;
  window.addEventListener('wheel', (e) => {
    if (!e.isTrusted) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const now = Date.now();
    if (now - accAt > 400) acc = 0;
    accAt = now;
    let v = Math.abs(e.deltaX) >= Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (e.deltaMode !== 0) v *= 40; // lines or pages
    if (!v) return;
    // one knob detent (or mouse-wheel notch) arrives as one big event: one step. A trackpad sends many small ones,
    // which are added up so a swipe is a few steps, not dozens.
    if (Math.abs(v) >= 40) { acc = 0; carThing.turn(Math.sign(v)); return; }
    acc += v;
    if (Math.abs(acc) >= 40) { const d = Math.sign(acc); acc = 0; carThing.turn(d); }
  }, { capture: true, passive: false });

  // a touch ends knob selection
  window.addEventListener('pointerdown', (e) => { if (e.isTrusted && mode !== 'idle') leave(); }, true);

  // Inside DeskThing the panel is a frame in DeskThing's own page. Key presses and the knob go to whichever frame has
  // focus, and DeskThing's page would map them to its own actions, so the panel takes focus and takes it back.
  if (window.top !== window) {
    const grab = () => { try { if (!document.hasFocus()) window.focus(); } catch (_) {} };
    window.addEventListener('load', grab);
    window.addEventListener('blur', () => setTimeout(grab, 50));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) grab(); });
    setInterval(grab, 2000);
    grab();
  }
})();
