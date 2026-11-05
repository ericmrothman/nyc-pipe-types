// Prints on a string: the hover Polaroids that hang off map pins, the red strings tying prints to
// their pins, and the flights that carry a print between the map, the open pipe's panel and the board.
import { pipeById } from './state.js';
import { shapeSvg, seedOf } from './shapes.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (x) => Number(x).toLocaleString('en-US');
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Hovering a pin casts its photo out as a Polaroid hanging from a red thumbtack, tied back to the
 * pin by a red string, right where the reader is looking. Clicking the pin lifts the print off the
 * map and sets it down as the open pipe's Polaroid in the panel, carrying its end of the string with
 * it; while a pipe is open, the string stays tied between its panel print and its pin, following the
 * map as it pans and zooms. Desktop only (phones have no hover; the layer is hidden there).
 *
 * Where a print hangs: never inside a 75px halo around the hovered pin, so its neighbours stay
 * visible and clickable. Of 8 compass pockets just outside the halo, it takes the one covering the
 * fewest nearby pins (a pin 80px away costs far more than one 250px away), preferring pockets behind
 * the pointer's direction of travel and, when moving between close pins, the pocket it's already in.
 *
 * Motion: the print swings from its tack (transform-origin 50% 10px). It casts out from the pin and
 * settles with one pendulum overshoot; moving between close pins it glides (time proportional to
 * distance) and its bottom lags behind the tack; it leaves quicker than it came. Clicked, it lifts on
 * a small arc and lands frame-for-frame on the panel print. The string sags like string, and its curve
 * trails a fast-moving end.
 */
const TACK_Y = 10;            // the tack's height on a print, and the pivot it swings from
const HALO = 75;              // px kept clear around the hovered pin
const CLEAR = 85;             // px from the pin to the nearest edge of a hanging print
const PRINT_MAX_PHOTO_W = 186;
const PRINT_MAX_PHOTO_H = 220;
const SLOTS = [['NE', 1, -1], ['NW', -1, -1], ['E', 1, 0], ['W', -1, 0], ['SE', 1, 1], ['SW', -1, 1], ['N', 0, -1], ['S', 0, 1]];
const PENDULUM = 'cubic-bezier(0.22, 1.25, 0.36, 1)';
const SWIFT_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';

/** A board card's resting tilt: a little askew, the same every time for the same pipe. */
export function cardTilt(id) {
  const t = ((seedOf(id) % 1000) / 1000) * 3.2 - 1.6;
  return Math.abs(t) < 0.4 ? (t < 0 ? -0.4 : 0.4) + t : t;
}

/** Where `node` sits inside `frame`, measured from frame's outer (border) edge, ignoring transforms. */
export function offsetIn(node, frame) {
  let x = 0; let y = 0; let n = node;
  while (n && n !== frame) {
    x += n.offsetLeft; y += n.offsetTop;
    const up = n.offsetParent;
    if (up && up !== frame) { x += up.clientLeft; y += up.clientTop; }
    n = up;
  }
  return { x: x + frame.clientLeft, y: y + frame.clientTop, w: node.offsetWidth, h: node.offsetHeight };
}

export function createPrints({ layer, stage, panel, pipeMap, getState, photoAspect, pipeTitle }) {
  const atlas = getState;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'strings');
  const paths = {}; const caps = {};
  for (const key of ['open', 'card', 'hover']) {
    paths[key] = document.createElementNS(NS, 'path');
    paths[key].setAttribute('class', `string string-${key}`);
    caps[key] = document.createElementNS(NS, 'circle');
    caps[key].setAttribute('class', `string-cap string-cap-${key}`);
    caps[key].setAttribute('r', '4.5');
    svg.append(paths[key]);
  }
  for (const key of ['open', 'card', 'hover']) svg.append(caps[key]); // tack heads over every string
  layer.append(svg); // on top of the prints (z-index), so a print landing under its string never pops

  let card = null;    // the print hanging for the hovered pin: { id, el, slot, tilt }
  let flying = null;  // a print on its way somewhere: { id, el, noString? }
  let exiting = [];   // prints dropping away, their strings fading with them
  let boardId = null; // the board card the pointer is on, strung to its pin
  let lastTilt = 0;
  let token = 0;
  let raf = 0;
  const sag = {};     // each string's springy curve point
  const samples = []; // recent pointer positions, for the direction of travel

  stage.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    samples.push({ x: e.clientX, y: e.clientY, t: performance.now() });
    while (samples.length > 8) samples.shift();
  });
  const travel = () => {
    const now = performance.now(); const recent = samples.filter((p) => now - p.t < 120);
    if (recent.length < 2) return null;
    const a = recent[0]; const b = recent[recent.length - 1]; const d = Math.hypot(b.x - a.x, b.y - a.y);
    return d > 4 ? { x: (b.x - a.x) / d, y: (b.y - a.y) / d } : null;
  };

  const lay = () => layer.getBoundingClientRect();
  const active = () => getComputedStyle(layer).display !== 'none';
  const clamp = (lo, v, hi) => Math.min(hi, Math.max(lo, v));
  const deg = (x) => (x * Math.PI) / 180;
  const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  function newTilt() {
    let t;
    do t = -6.5 + Math.random() * 12; while (Math.abs(t - lastTilt) < 2.5 || Math.abs(t) < 0.8);
    lastTilt = t;
    return t;
  }

  /** A pipe's pin, in layer coordinates. */
  function pinPoint(id) {
    const p = pipeById(atlas(), id);
    if (!p) return null;
    const pt = pipeMap.map.project([p.lng, p.lat]);
    const m = pipeMap.map.getContainer().getBoundingClientRect(); const L = lay();
    return { x: m.left + pt.x - L.left, y: m.top + pt.y - L.top, inMap: pt.x >= 0 && pt.y >= 0 && pt.x <= m.width && pt.y <= m.height };
  }

  /** The centre of an element's tack, in layer coordinates (exact mid-animation too). */
  function tackOf(frame) {
    const t = frame && $('.tack', frame);
    if (!t) return null;
    const r = t.getBoundingClientRect(); const L = lay();
    return { x: r.left + r.width / 2 - L.left, y: r.top + r.height / 2 - L.top };
  }
  /** A tack inside the panel, if it's scrolled into view there. */
  function panelTackOf(frame) {
    if (!frame || frame.style.visibility === 'hidden' || frame.closest('[hidden]')) return null;
    const t = tackOf(frame); const body = panel.getBoundingClientRect(); const L = lay();
    if (!t || t.y + L.top < body.top + 4 || t.y + L.top > body.bottom - 4) return null;
    return t;
  }

  /**
   * One string from pin a to tack b. Its curve point is a damped spring chasing the resting sag, so the
   * string bounces once or twice when it hooks on, lands or is pulled; a new string shoots out from
   * the tack to the pin in ~140ms.
   */
  function string(key, a, b, opacity = 1) {
    const path = paths[key]; const cap = caps[key];
    if (!a || !b || opacity <= 0.02) { path.style.display = 'none'; cap.style.display = 'none'; delete sag[key]; return false; }
    const now = performance.now();
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const target = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + Math.min(44, d * 0.09) };
    let s = sag[key];
    if (!s) s = sag[key] = { x: target.x, y: target.y - Math.min(14, d * 0.05), vx: 0, vy: 5.5, born: now, last: now, progress: 0 };
    if (reducedMotion()) Object.assign(s, target, { vx: 0, vy: 0, progress: 1 });
    else {
      const dt = clamp(0.25, (now - s.last) / 16.67, 3);
      const damp = Math.pow(0.74, dt);
      s.vx = (s.vx + (target.x - s.x) * 0.24 * dt) * damp;
      s.vy = (s.vy + (target.y - s.y) * 0.24 * dt) * damp;
      s.x += s.vx * dt; s.y += s.vy * dt;
      s.progress = Math.min(1, (now - s.born) / 140);
    }
    s.last = now;
    const p = 1 - Math.pow(1 - s.progress, 3);
    // Drawn from the tack toward the pin and cut at p (de Casteljau), so a new string shoots out.
    const q = lerp(b, s, p); const tip = lerp(q, lerp(s, a, p), p);
    path.setAttribute('d', `M${b.x.toFixed(1)} ${b.y.toFixed(1)}Q${q.x.toFixed(1)} ${q.y.toFixed(1)} ${tip.x.toFixed(1)} ${tip.y.toFixed(1)}`);
    path.style.display = ''; path.style.opacity = String(opacity);
    cap.setAttribute('cx', b.x.toFixed(1)); cap.setAttribute('cy', b.y.toFixed(1));
    cap.style.display = ''; cap.style.opacity = String(opacity);
    return s.progress < 1 || Math.hypot(s.vx, s.vy) > 0.05 || Math.hypot(target.x - s.x, target.y - s.y) > 0.3;
  }

  function draw() {
    let busy = false;
    const hanging = (flying && !flying.noString && flying) || card || exiting[exiting.length - 1] || null;
    if (hanging) busy = string('hover', pinPoint(hanging.id), tackOf(hanging.el), parseFloat(getComputedStyle(hanging.el).opacity)) || busy;
    else string('hover', null);
    const openId = atlas().focus.kind === 'inspect' && !flying ? atlas().focus.pipeId : null;
    const openPin = openId && pinPoint(openId);
    busy = string('open', openPin && openPin.inMap ? openPin : null, openId && panelTackOf($('.inspect .photo-frame .photo-button', panel))) || busy;
    const boardPin = boardId && atlas().focus.kind === 'rest' && pinPoint(boardId);
    busy = string('card', boardPin && boardPin.inMap ? boardPin : null, boardPin && panelTackOf($(`.pipe-card[data-pipe-card="${CSS.escape(boardId)}"]`, panel))) || busy;
    return busy || [...layer.querySelectorAll('.polaroid')].some((c) => c.getAnimations().some((x) => x.playState === 'running'));
  }
  function loop() { raf = 0; if (draw()) raf = requestAnimationFrame(loop); }
  function kick() { if (!raf) raf = requestAnimationFrame(loop); }

  /** Picks the pocket a print of size W×H hangs in, in layer coordinates. */
  function place(id, W, H, tilt, keepSlot) {
    const pin = pinPoint(id); const L = lay(); const st = stage.getBoundingClientRect();
    const grow = Math.abs(Math.sin(deg(tilt))) * Math.max(W, H) * 0.5 + 2; // what the tilt adds to its footprint
    const B = { x0: st.left - L.left + 16 + grow, y0: st.top - L.top + 16 + grow, x1: st.right - L.left - 16 - grow, y1: st.bottom - L.top - 16 - grow };
    const m = pipeMap.map.getContainer().getBoundingClientRect();
    const others = pipeMap.pinsPx().filter((p) => p.id !== id).map((p) => ({ x: m.left + p.x - L.left, y: m.top + p.y - L.top }));
    const furniture = $$('[data-map-obstacle]', stage).map((n) => n.getBoundingClientRect()).filter((r) => r.width)
      .map((r) => ({ x0: r.left - L.left, y0: r.top - L.top, x1: r.right - L.left, y1: r.bottom - L.top }));
    const v = travel();
    let best = null;
    SLOTS.forEach(([name, sx, sy], i) => {
      const reach = (sx && sy ? CLEAR * Math.SQRT1_2 : CLEAR) + grow; // clear of the halo even when tilted
      const cx = pin.x + sx * (reach + W / 2); const cy = pin.y + sy * (reach + H / 2);
      const raw = { x0: cx - W / 2, y0: cy - H / 2 };
      // Off the map's edge? Slide it back inside, then make sure that didn't push it into the halo.
      const x0 = clamp(B.x0, raw.x0, Math.max(B.x0, B.x1 - W)); const y0 = clamp(B.y0, raw.y0, Math.max(B.y0, B.y1 - H));
      const box = { x0, y0, x1: x0 + W, y1: y0 + H };
      const slid = Math.abs(x0 - raw.x0) + Math.abs(y0 - raw.y0);
      const gap = Math.hypot(Math.max(box.x0 - pin.x, 0, pin.x - box.x1), Math.max(box.y0 - pin.y, 0, pin.y - box.y1)) - grow;
      let score = (slid > 0 ? 0.5 + slid * 0.001 : 0) + (gap < HALO ? 1000 + (HALO - gap) : 0);
      for (const o of others) {
        if (o.x > box.x0 - 16 && o.x < box.x1 + 16 && o.y > box.y0 - 16 && o.y < box.y1 + 16) score += 1 / Math.max(40, Math.hypot(o.x - pin.x, o.y - pin.y));
      }
      for (const f of furniture) if (f.x0 < box.x1 && f.x1 > box.x0 && f.y0 < box.y1 && f.y1 > box.y0) score += 1;
      if (v) { const ahead = (sx * v.x + sy * v.y) / Math.hypot(sx, sy); if (ahead > 0.3) score += 0.02 * ahead; }
      if (name === keepSlot) score -= 0.01;
      score += i * 0.0001;
      if (!best || score < best.score) best = { score, name, box };
    });
    return { slot: best.name, left: best.box.x0, top: best.box.y0 };
  }

  function fill(c, p, aspect, photoW) {
    c.dataset.id = p.id;
    c.style.width = `${photoW + 24}px`;
    c.innerHTML = `<span class="tack" aria-hidden="true"></span><img src="${esc(p.photoUrl)}" alt="" style="aspect-ratio: ${aspect}">
      <figcaption class="polaroid-caption"><span class="shapes">${p.allTypes.map((t) => shapeSvg(t, 14)).join('')}</span>
      <span class="polaroid-title">${esc(pipeTitle(p))}</span><span class="polaroid-claps">👏 ${n(atlas().claps[p.id] ?? 0)}</span></figcaption>`;
  }

  /** Stops a print's animations where they are, so the next one starts from what's on screen. */
  function freeze(c) {
    const cs = getComputedStyle(c);
    const now = { translate: cs.translate, scale: cs.scale, rotate: cs.rotate, opacity: cs.opacity };
    c.getAnimations().forEach((x) => x.cancel());
    Object.assign(c.style, now);
    return now;
  }
  const xy = (v) => { const [x = 0, y = 0] = v === 'none' ? [] : v.split(' ').map(parseFloat); return { x, y }; };

  function drop(k) {
    if (!k) return;
    if (card === k) card = null;
    if (reducedMotion()) { k.el.remove(); return; }
    exiting.push(k);
    const now = freeze(k.el); const t = xy(now.translate);
    k.el.animate({
      translate: [`${t.x}px ${t.y}px`, `${t.x}px ${t.y + 18}px`], scale: [now.scale === 'none' ? 1 : now.scale, 0.88], opacity: [now.opacity, 0],
    }, { duration: 130, easing: 'cubic-bezier(0.7, 0, 0.84, 0)', fill: 'forwards' }).finished.then(() => {
      k.el.remove(); exiting = exiting.filter((x) => x !== k); kick();
    }, () => {});
    kick();
  }

  async function show(p) {
    if (card && card.id === p.id) return;
    const my = ++token;
    const probe = new Image();
    probe.src = p.photoUrl;
    await probe.decode().catch(() => {}); // its shape decides the print's size and pocket
    if (my !== token) return;
    const aspect = probe.naturalWidth ? `${probe.naturalWidth} / ${probe.naturalHeight}` : '1';
    if (probe.naturalWidth) photoAspect.set(p.id, aspect); // the panel reserves this exact shape later
    const ratio = probe.naturalWidth ? probe.naturalWidth / probe.naturalHeight : 1;
    const photoW = Math.round(Math.min(PRINT_MAX_PHOTO_W, PRINT_MAX_PHOTO_H * ratio));
    const tilt = newTilt();
    const toPin = pinPoint(p.id);
    // A print still dropping away from a pin next door is caught and carried over, not respawned.
    if (!card && exiting.length) {
      const k = exiting[exiting.length - 1]; const from = pinPoint(k.id);
      if (k.el.isConnected && from && toPin && Math.hypot(toPin.x - from.x, toPin.y - from.y) < 100) {
        exiting = exiting.filter((x) => x !== k); card = k;
      }
    }
    const fromPin = card && pinPoint(card.id);
    if (card && fromPin && toPin && Math.hypot(toPin.x - fromPin.x, toPin.y - fromPin.y) < 100) glide(p, aspect, photoW, tilt);
    else { drop(card); spawn(p, aspect, photoW, tilt); }
    kick();
  }

  function spawn(p, aspect, photoW, tilt) {
    const c = document.createElement('figure');
    c.className = 'polaroid';
    c.dataset.tilt = tilt.toFixed(2);
    fill(c, p, aspect, photoW);
    c.style.visibility = 'hidden';
    layer.append(c);
    const W = c.offsetWidth; const H = c.offsetHeight;
    const spot = place(p.id, W, H, tilt, null);
    Object.assign(c.style, { left: `${spot.left}px`, top: `${spot.top}px`, rotate: `${tilt}deg`, visibility: '' });
    c.dataset.slot = spot.slot;
    card = { id: p.id, el: c, slot: spot.slot, tilt };
    if (reducedMotion()) return;
    // Cast out from the pin: it starts 45% of the way along the string, small, and swings to rest.
    const pin = pinPoint(p.id); const tack = { x: spot.left + W / 2, y: spot.top + TACK_Y };
    const sx = (pin.x - tack.x) * 0.55; const sy = (pin.y - tack.y) * 0.55;
    c.animate({ translate: [`${sx}px ${sy}px`, '0px 0px'], scale: [0.55, 1], opacity: [0, 1] }, { duration: 190, easing: SWIFT_OUT });
    c.animate({ rotate: [`${tilt - Math.sign(tack.x - pin.x || 1) * 8}deg`, `${tilt}deg`] }, { duration: 240, easing: PENDULUM });
  }

  function glide(p, aspect, photoW, tilt) {
    const k = card; const c = k.el;
    const before = tackOf(c);
    const now = freeze(c);
    fill(c, p, aspect, photoW);
    c.dataset.tilt = tilt.toFixed(2);
    const W = c.offsetWidth; const H = c.offsetHeight;
    const spot = place(p.id, W, H, tilt, k.slot);
    Object.assign(c.style, { left: `${spot.left}px`, top: `${spot.top}px`, translate: '0px 0px', scale: '1', opacity: '1', rotate: `${tilt}deg` });
    c.dataset.slot = spot.slot;
    const after = { x: spot.left + W / 2, y: spot.top + TACK_Y };
    const dx = after.x - before.x; const dy = after.y - before.y;
    const prevTilt = k.tilt;
    Object.assign(k, { id: p.id, slot: spot.slot, tilt });
    if (reducedMotion()) return;
    const dur = Math.round(clamp(120, Math.hypot(dx, dy) * 0.85, 240));
    // (a print caught mid-drop also recovers its size and opacity on the way)
    c.animate({ translate: [`${-dx}px ${-dy}px`, '0px 0px'], scale: [now.scale === 'none' ? 1 : now.scale, 1], opacity: [now.opacity, 1] }, { duration: dur, easing: SWIFT_OUT });
    // the heavy bottom lags behind the tack, then swings once past its new angle
    c.animate({ rotate: [`${prevTilt}deg`, `${prevTilt - Math.sign(dx || 1) * 6}deg`, `${tilt}deg`], offset: [0, 0.4, 1] }, { duration: Math.max(dur, 200), easing: PENDULUM });
  }

  /**
   * Flies a print onto a Polaroid frame in the panel (the open pipe's print, or a card on the board),
   * landing on it frame for frame: as it scales up or down, its border, padding, shadow, tack and photo
   * edge are resized so they arrive at exactly the target's sizes, and its caption tucks away. The
   * target is hidden until the print is on it, then shown as the print goes.
   */
  function flyInto(k, target, rotDeg, { toPanel = true, duration = null, lift = 22 } = {}) {
    const c = k.el;
    flying = k;
    c.classList.add('is-becoming');
    target.style.visibility = 'hidden';
    const now = freeze(c);
    const L = lay();
    const W = c.offsetWidth; const tw = target.offsetWidth; const th = target.offsetHeight;
    const s = tw / W; // the landed frame is exactly as wide as the target's
    const tImg = $('img', target); const img = $('img', c);
    const ph = offsetIn(tImg, target); const tb = target.getBoundingClientRect(); const tbw = target.clientTop;
    const rot = deg(rotDeg); const cos = Math.cos(rot); const sin = Math.sin(rot);
    // The target photo's corner on screen: its untilted layout, turned about the frame's centre.
    const lx = ph.x - tw / 2; const ly = ph.y - th / 2;
    const goal = { x: tb.left + tb.width / 2 + cos * lx - sin * ly - L.left, y: tb.top + tb.height / 2 + sin * lx + cos * ly - L.top };
    const O = { x: W / 2, y: TACK_Y }; const j = { x: ph.x / s - O.x, y: ph.y / s - O.y };
    const t = { x: goal.x - c.offsetLeft - O.x - s * (cos * j.x - sin * j.y), y: goal.y - c.offsetTop - O.y - s * (sin * j.x + cos * j.y) };
    const t0 = xy(now.translate); const s0 = now.scale === 'none' ? 1 : parseFloat(now.scale); const r0 = now.rotate === 'none' ? 0 : parseFloat(now.rotate);
    const dur = duration || Math.round(clamp(240, Math.hypot(t.x - t0.x, t.y - t0.y) * 0.45, 400));
    const mid = { x: t0.x + (t.x - t0.x) * 0.45, y: t0.y + (t.y - t0.y) * 0.45 - lift }; // lifted on a small arc
    const opts = { duration: dur, easing: SWIFT_OUT, fill: 'forwards' };
    c.animate({
      translate: [`${t0.x}px ${t0.y}px`, `${mid.x}px ${mid.y}px`, `${t.x}px ${t.y}px`],
      scale: [s0, (s0 + (s - s0) * 0.45) * (lift ? 1.03 : 1), s],
      rotate: [`${r0}deg`, `${r0 + (rotDeg - r0) * 0.45}deg`, `${rotDeg}deg`],
      offset: [0, 0.45, 1], opacity: [now.opacity, 1, 1],
    }, opts).finished.then(() => {
      target.style.visibility = '';
      if (toPanel && sag.hover) sag.open = { ...sag.hover, vy: sag.hover.vy + 4, progress: 1 }; // set down with a little bounce
      delete sag.hover;
      c.remove(); flying = null;
      draw(); kick(); // hand the string straight to the landed print, this same frame
    }, () => {});
    // frame, shadow, photo edge and tack resize by 1/s so they land at the target's own sizes
    const cs = getComputedStyle(c); const ts = getComputedStyle(target);
    const shadow = (ts.boxShadow.match(/(-?[\d.]+)px (-?[\d.]+)px/) || [0, 4, 4]).slice(1).map(Number);
    c.animate({
      borderWidth: [cs.borderTopWidth, `${tbw / s}px`],
      paddingTop: [cs.paddingTop, `${(ph.y - tbw) / s}px`], paddingLeft: [cs.paddingLeft, `${(ph.x - tbw) / s}px`],
      paddingRight: [cs.paddingRight, `${(tw - ph.x - ph.w - tbw) / s}px`], paddingBottom: [cs.paddingBottom, `${(th - ph.y - ph.h - tbw) / s}px`],
      boxShadow: [cs.boxShadow, `${shadow[0] / s}px ${shadow[1] / s}px 0 #232220`],
    }, opts);
    img.animate({ borderWidth: [getComputedStyle(img).borderTopWidth, `${parseFloat(getComputedStyle(tImg).borderTopWidth) / s}px`] }, opts);
    const tackT = $('.tack', target); const tackC = $('.tack', c);
    if (tackT && tackC) {
      const ty = tbw + parseFloat(getComputedStyle(tackT).top); // the target tack's centre, from its outer edge
      tackC.animate({ top: [getComputedStyle(tackC).top, `${ty / s - tbw / s}px`], scale: [1, 1 / s] }, opts);
    }
    const cap = $('.polaroid-caption', c);
    if (cap) cap.animate({ opacity: [1, 0], height: [`${cap.offsetHeight}px`, '0px'], marginTop: [getComputedStyle(cap).marginTop, '0px'] }, opts);
    kick();
  }

  /**
   * A print made in the image of a framed photo in the panel (a board card, or the open pipe's
   * print), laid exactly over it, ready to fly. Null when there's nothing on screen to copy.
   */
  function flyerFrom(src, id, rotDeg) {
    const p = pipeById(atlas(), id); const sImg = src && $('img', src);
    if (!p || !sImg || !sImg.offsetWidth) return null;
    const body = panel.getBoundingClientRect(); const sr = src.getBoundingClientRect();
    if (sr.bottom < body.top || sr.top > body.bottom) return null; // scrolled out of view
    const aspect = photoAspect.get(id) || (sImg.naturalWidth ? `${sImg.naturalWidth} / ${sImg.naturalHeight}` : null);
    if (!aspect) return null;
    const c = document.createElement('figure');
    c.className = 'polaroid is-flyer';
    c.dataset.id = id;
    c.innerHTML = `<span class="tack" aria-hidden="true"></span><img src="${esc(sImg.currentSrc || sImg.src)}" alt="" style="aspect-ratio: ${aspect}">`;
    const ph = offsetIn(sImg, src); const bw = src.clientTop; const W = src.offsetWidth; const H = src.offsetHeight;
    Object.assign(c.style, {
      width: `${W}px`, borderWidth: `${bw}px`, boxShadow: getComputedStyle(src).boxShadow,
      paddingTop: `${ph.y - bw}px`, paddingLeft: `${ph.x - bw}px`, paddingRight: `${W - ph.x - ph.w - bw}px`, paddingBottom: `${H - ph.y - ph.h - bw}px`,
    });
    $('img', c).style.borderWidth = getComputedStyle(sImg).borderTopWidth;
    const sTack = $('.tack', src);
    if (sTack) $('.tack', c).style.top = getComputedStyle(sTack).top;
    layer.append(c);
    // frame centre on frame centre, same tilt
    const L = lay(); const C = { x: sr.left + sr.width / 2 - L.left, y: sr.top + sr.height / 2 - L.top };
    const r = deg(rotDeg); const vx = W / 2 - W / 2; const vy = H / 2 - TACK_Y;
    const left = C.x - W / 2 - (Math.cos(r) * vx - Math.sin(r) * vy); const top = C.y - TACK_Y - (Math.sin(r) * vx + Math.cos(r) * vy);
    Object.assign(c.style, { left: `${left}px`, top: `${top}px`, rotate: `${rotDeg}deg` });
    return { id, el: c };
  }

  /** The hovered map print flies to the panel and lands as the open pipe's Polaroid. */
  function become(id) {
    if (!card || card.id !== id) { hide({ instant: true }); return false; }
    const k = card; card = null; token++;
    const target = $('.inspect .photo-frame:not([hidden]) .photo-button', panel);
    if (reducedMotion() || !target) { drop(k); kick(); return false; }
    flyInto(k, target, -1);
    return true;
  }

  /**
   * Around any change of what the panel shows, driven by the change itself (a click on the board or a
   * pin, Escape, ← All pipes, Back/Forward all look the same here). `before(prev, next)` runs while the
   * old panel is still on screen and copies the framed photo about to vanish; `after()` runs once the new
   * panel is in and sends that copy to its new home:
   *   opening a pipe:  the print already hanging for its pin flies in (become); failing that, its card
   *                    on the board flies up into the open pipe's print;
   *   back to board:   the open pipe's print flies back down into its card.
   */
  function before(prev, next) {
    const a = prev.focus; const b = next.focus;
    const opening = b.kind === 'inspect' && !(a.kind === 'inspect' && a.pipeId === b.pipeId);
    if (opening && card && card.id === b.pipeId) return { held: b.pipeId };
    const settled = active() && !reducedMotion() && prev.loaded && next.loaded;
    if (settled && opening && a.kind === 'rest') {
      const src = $(`.pipe-card[data-pipe-card="${CSS.escape(b.pipeId)}"]`, panel);
      const f = flyerFrom(src, b.pipeId, cardTilt(b.pipeId));
      if (f) return { to: 'panel', flyer: f, strung: boardId === b.pipeId && sag.card ? { ...sag.card } : null };
    }
    if (settled && a.kind === 'inspect' && b.kind === 'rest') {
      const f = flyerFrom($('.inspect .photo-frame:not([hidden]) .photo-button', panel), a.pipeId, -1);
      if (f) return { to: 'card', flyer: f };
    }
    return opening ? { to: null } : null; // a newly opened pipe clears any print hanging for another pin
  }
  function after(handoff) {
    if (!handoff) return;
    if (handoff.held) { become(handoff.held); return; }
    hide({ instant: true });
    const { to, flyer } = handoff;
    if (!flyer) return;
    if (to === 'panel') {
      const target = atlas().focus.kind === 'inspect' && atlas().focus.pipeId === flyer.id && $('.inspect .photo-frame:not([hidden]) .photo-button', panel);
      if (target) {
        if (handoff.strung) sag.hover = handoff.strung; // the card's string stays tied on, no fresh cast
        flyInto(flyer, target, -1, { lift: 12 });
        draw(); // strung from this frame on
        return;
      }
    } else {
      const target = atlas().focus.kind === 'rest' && $(`.pipe-card[data-pipe-card="${CSS.escape(flyer.id)}"]`, panel);
      const body = panel.getBoundingClientRect(); const r = target && target.getBoundingClientRect();
      if (r && r.top >= body.top - 20 && r.bottom <= body.bottom + 20) {
        flyer.noString = true; // unpinned from the map on the way back to the board
        flyInto(flyer, target, cardTilt(flyer.id), { toPanel: false, duration: 260, lift: 0 });
        return;
      }
    }
    flyer.el.animate({ opacity: [1, 0] }, { duration: 120, fill: 'forwards' }).finished.then(() => flyer.el.remove(), () => {});
  }

  /** The board card under the pointer gets a string to its pin. */
  function hoverCard(id) {
    if (boardId === id) return;
    boardId = id;
    if (!id) delete sag.card;
    kick();
  }

  function hide({ instant = false } = {}) {
    token++;
    if (instant) {
      layer.querySelectorAll('.polaroid:not(.is-becoming):not(.is-flyer)').forEach((c) => c.remove());
      card = null; exiting = []; kick();
      return;
    }
    drop(card); kick(); // the moment the pointer is off the pin
  }

  return { show, hide, kick, before, after, hoverCard };
}
