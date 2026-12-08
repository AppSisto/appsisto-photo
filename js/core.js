// Jádro: stav aplikace, dokumenty, vrstvy (s maskou a styly), výběr, historie, vykreslování.
// Pravidlo: plátna (vrstev, masek, výběru) se nikdy nemění na místě – před úpravou
// se nahradí kopií. Díky tomu mohou snímky historie i mezipaměti plátna sdílet.

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

export const S = {
  docs: [],
  doc: null,
  tool: 'move',
  fg: '#000000',
  bg: '#ffffff',
  clipboard: null,   // {canvas, x, y}
  preview: null,     // {layerId, draw(ctx, layer)} nebo {layerId, target: 'pixels'|'mask', surface: () => ({canvas, x, y})}
  overlay: null,     // fn(ctx) – kreslení přes plátno v obrazovkových px
  afterDraw: null,   // fn() – po vykreslení (pravítka)
  showGuides: true,
  opts: {
    move: { autoSelect: true },
    select: { mode: 'new', feather: 0 },
    wand: { tolerance: 32, contiguous: true, allLayers: false },
    brush: { size: 30, hardness: 80, opacity: 100 },
    eraser: { size: 40, hardness: 80, opacity: 100 },
    clone: { size: 40, hardness: 60, opacity: 100, aligned: true },
    gradient: { type: 'linear', preset: 'fg-bg', opacity: 100, reverse: false },
    bucket: { tolerance: 32, opacity: 100, contiguous: true },
    crop: { ratio: 'free' },
    text: { font: 'Arial', size: 48, bold: false, italic: false, align: 'left' },
    shape: { kind: 'rect', radius: 0, width: 4 },
  },
};

// ---------- události ----------
const listeners = {};
export function on(ev, fn) { (listeners[ev] ||= []).push(fn); }
export function emit(ev, ...a) { (listeners[ev] || []).forEach(fn => fn(...a)); }
export function emitAll() { ['doc', 'layers', 'history', 'view'].forEach(e => emit(e)); render(); }

// ---------- pomocné ----------
export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
export function cloneCanvas(c) {
  const n = makeCanvas(c.width, c.height);
  n.getContext('2d').drawImage(c, 0, 0);
  return n;
}
export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}
export function grayHex(hex) {
  const [r, g, b] = hexToRgb(hex);
  const v = Math.round(0.299 * r + 0.587 * g + 0.114 * b).toString(16).padStart(2, '0');
  return '#' + v + v + v;
}
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

let toastTimer = 0;
export function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

// ---------- dokument a vrstvy ----------
let uid = 1;
export function newLayer(name, w, h, x = 0, y = 0) {
  return { id: uid++, name, canvas: makeCanvas(w, h), x, y, opacity: 1, blend: 'source-over', visible: true, text: null, mask: null, fx: null, editMask: false };
}

export function createDoc(name, w, h, bg = 'white') {
  const d = {
    id: uid++, name, w, h, layers: [], activeId: null, selection: null, guides: [],
    history: [], hIndex: -1, zoom: 1, panX: 0, panY: 0, dirty: false, counter: 1, lastPt: null,
  };
  if (bg !== 'none') {
    const l = newLayer(bg === 'transparent' ? 'Vrstva 1' : 'Pozadí', w, h);
    if (bg === 'transparent') d.counter = 2;
    else {
      const c = l.canvas.getContext('2d');
      c.fillStyle = bg === 'white' ? '#ffffff' : bg;
      c.fillRect(0, 0, w, h);
    }
    d.layers.push(l);
    d.activeId = l.id;
  }
  return d;
}

export function addDoc(d, label = 'Nový') {
  S.docs.push(d);
  S.doc = d;
  d.history = [{ name: label, snap: snapshot(d) }];
  d.hIndex = 0;
  S.preview = null;
  fitView();
  emit('switch');
  emitAll();
}

export function setDoc(d) {
  S.doc = d;
  S.preview = null;
  emit('switch');
  emitAll();
}

export function closeDoc(d) {
  const i = S.docs.indexOf(d);
  if (i < 0) return;
  S.docs.splice(i, 1);
  if (S.doc === d) setDoc(S.docs[Math.min(i, S.docs.length - 1)] || null);
  else emitAll();
}

export function activeLayer() {
  const d = S.doc;
  return d ? d.layers.find(l => l.id === d.activeId) || null : null;
}

export function insertLayer(l) {
  const d = S.doc;
  const i = d.layers.findIndex(x => x.id === d.activeId);
  d.layers.splice(i < 0 ? d.layers.length : i + 1, 0, l);
  d.activeId = l.id;
}

// Plocha, do které se právě kreslí: pixely vrstvy, nebo její maska.
export function surf(l) { return l.editMask && l.mask ? l.mask : l; }
export function editingMask(l = activeLayer()) { return !!(l && l.editMask && l.mask); }

// Nahradí plátno plochy kopií (volitelně rozšířenou tak, aby kryla celý dokument) a vrátí její kontext.
export function editCtx(s, cover = true) {
  const d = S.doc;
  let x0 = s.x, y0 = s.y, x1 = s.x + s.canvas.width, y1 = s.y + s.canvas.height;
  if (cover) { x0 = Math.min(x0, 0); y0 = Math.min(y0, 0); x1 = Math.max(x1, d.w); y1 = Math.max(y1, d.h); }
  const c = makeCanvas(x1 - x0, y1 - y0);
  const ctx = c.getContext('2d');
  ctx.drawImage(s.canvas, s.x - x0, s.y - y0);
  s.canvas = c; s.x = x0; s.y = y0;
  return ctx;
}

// Výsledek úpravy omezí na výběr: mimo výběr zůstane původní obsah, na měkkých okrajích se prolne.
export function selBlend(before, after, x, y) {
  const sel = S.doc.selection;
  if (!sel) return after;
  const a = cloneCanvas(after), ag = a.getContext('2d');
  ag.globalCompositeOperation = 'destination-in';
  ag.drawImage(sel.mask, -x, -y);
  const b = cloneCanvas(before), bg = b.getContext('2d');
  bg.globalCompositeOperation = 'destination-out';
  bg.drawImage(sel.mask, -x, -y);
  bg.globalCompositeOperation = 'lighter';
  bg.drawImage(a, 0, 0);
  return b;
}

// Kreslení do aktivní plochy vrstvy v souřadnicích dokumentu, omezené výběrem.
// fn(ctx, isMask) – u masky kreslete odstíny šedi (černá skrývá, bílá odkrývá).
export function withLayerCtx(layer, fn) {
  const s = surf(layer), isMask = s !== layer;
  editCtx(s);
  const before = s.canvas, after = cloneCanvas(before), ctx = after.getContext('2d');
  ctx.save();
  ctx.translate(-s.x, -s.y);
  fn(ctx, isMask);
  ctx.restore();
  s.canvas = selBlend(before, after, s.x, s.y);
  if (!isMask) layer.text = null;
}

// ---------- historie ----------
function cloneLayer(l) {
  return { ...l, text: l.text ? { ...l.text } : null, mask: l.mask ? { ...l.mask } : null, fx: l.fx ? JSON.parse(JSON.stringify(l.fx)) : null };
}
function snapshot(d) {
  return { w: d.w, h: d.h, activeId: d.activeId, selection: d.selection, layers: d.layers.map(cloneLayer) };
}

export function commit(name) {
  const d = S.doc;
  if (!d) return;
  d.history.length = d.hIndex + 1;
  d.history.push({ name, snap: snapshot(d) });
  if (d.history.length > 40) d.history.shift();
  d.hIndex = d.history.length - 1;
  d.dirty = true;
  emitAll();
}

export function restore(i) {
  const d = S.doc;
  if (!d || i < 0 || i >= d.history.length) return;
  const s = d.history[i].snap;
  d.w = s.w; d.h = s.h; d.activeId = s.activeId; d.selection = s.selection;
  d.layers = s.layers.map(cloneLayer);
  d.hIndex = i;
  d.dirty = true;
  S.preview = null;
  emit('switch');
  emitAll();
}
export function undo() { if (S.doc && S.doc.hIndex > 0) restore(S.doc.hIndex - 1); }
export function redo() { if (S.doc && S.doc.hIndex < S.doc.history.length - 1) restore(S.doc.hIndex + 1); }

// ---------- maska a styly vrstvy ----------
// Maska je šedotónové plátno: bílá = viditelné, černá = skryté, průhledná místa = bílá.
const alphaCache = new WeakMap();
export function maskAlpha(mc) {
  let a = alphaCache.get(mc);
  if (a) return a;
  a = makeCanvas(mc.width, mc.height);
  const src = mc.getContext('2d').getImageData(0, 0, mc.width, mc.height), d = src.data;
  for (let i = 0; i < d.length; i += 4) {
    const al = d[i + 3], lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i + 3] = (lum * al) / 255 + (255 - al);
    d[i] = d[i + 1] = d[i + 2] = 255;
  }
  a.getContext('2d').putImageData(src, 0, 0);
  alphaCache.set(mc, a);
  return a;
}

function applyMask(canvas, x, y, m) {
  const am = makeCanvas(canvas.width, canvas.height), g = am.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, am.width, am.height);
  g.globalCompositeOperation = 'destination-out';
  g.fillRect(m.x - x, m.y - y, m.canvas.width, m.canvas.height);
  g.globalCompositeOperation = 'source-over';
  g.drawImage(maskAlpha(m.canvas), m.x - x, m.y - y);
  const out = cloneCanvas(canvas), o = out.getContext('2d');
  o.globalCompositeOperation = 'destination-in';
  o.drawImage(am, 0, 0);
  return out;
}

function tinted(canvas, color) {
  const t = cloneCanvas(canvas), g = t.getContext('2d');
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, t.width, t.height);
  return t;
}

let canvasFilter = null;
function supportsCanvasFilter() {
  if (canvasFilter !== null) return canvasFilter;
  const c = makeCanvas(9, 9), g = c.getContext('2d');
  canvasFilter = false;
  if ('filter' in g) {
    g.filter = 'blur(2px)';
    g.fillRect(4, 4, 1, 1);
    canvasFilter = g.getImageData(1, 4, 1, 1).data[3] > 0;
  }
  return canvasFilter;
}

// Rozostření plátna (zachová velikost); blurFn je záložní výpočet na CPU.
export let blurFallback = null;
export function setBlurFallback(fn) { blurFallback = fn; }
export function blurCanvas(c, r) {
  if (r <= 0) return c;
  if (supportsCanvasFilter()) {
    const o = makeCanvas(c.width, c.height), g = o.getContext('2d');
    g.filter = `blur(${r / 2}px)`;
    g.drawImage(c, 0, 0);
    return o;
  }
  const img = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  blurFallback(img, { r });
  const o = makeCanvas(c.width, c.height);
  o.getContext('2d').putImageData(img, 0, 0);
  return o;
}

export function defaultFx() {
  return {
    shadow: { on: false, color: '#000000', opacity: 50, angle: 135, distance: 10, size: 12 },
    stroke: { on: false, color: '#000000', size: 3, opacity: 100 },
  };
}
export const hasFx = l => !!(l.fx && (l.fx.shadow.on || l.fx.stroke.on));

function applyFx(canvas, x, y, fx) {
  const sh = fx.shadow, st = fx.stroke;
  const dx = sh.on ? Math.round(-Math.cos(sh.angle * Math.PI / 180) * sh.distance) : 0;
  const dy = sh.on ? Math.round(Math.sin(sh.angle * Math.PI / 180) * sh.distance) : 0;
  const pad = Math.ceil(Math.max(sh.on ? Math.max(Math.abs(dx), Math.abs(dy)) + sh.size * 1.5 : 0, st.on ? st.size + 2 : 0)) + 2;
  const out = makeCanvas(canvas.width + pad * 2, canvas.height + pad * 2), g = out.getContext('2d');
  if (sh.on) {
    let s = makeCanvas(out.width, out.height);
    s.getContext('2d').drawImage(tinted(canvas, sh.color), pad, pad);
    s = blurCanvas(s, sh.size);
    g.globalAlpha = sh.opacity / 100;
    g.drawImage(s, dx, dy);
    g.globalAlpha = 1;
  }
  if (st.on && st.size > 0) {
    const sil = tinted(canvas, st.color), ring = makeCanvas(out.width, out.height), rg = ring.getContext('2d');
    for (const f of [1, 0.66, 0.33]) {
      const r = st.size * f, n = Math.max(8, Math.ceil(2 * Math.PI * r));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        rg.drawImage(sil, pad + Math.cos(a) * r, pad + Math.sin(a) * r);
      }
    }
    g.globalAlpha = st.opacity / 100;
    g.drawImage(ring, 0, 0);
    g.globalAlpha = 1;
  }
  g.drawImage(canvas, pad, pad);
  return { canvas: out, x: x - pad, y: y - pad };
}

// Výsledný vzhled vrstvy (pixely → maska → styly). Mezipaměť podle identity pláten.
const renderCache = new WeakMap();
export function layerRender(l, noCache) {
  const m = l.mask && l.mask.enabled ? l.mask : null, fx = hasFx(l) ? l.fx : null;
  if (!m && !fx) return { canvas: l.canvas, x: l.x, y: l.y };
  const key = `${l.x},${l.y}|${m ? `${m.x},${m.y}` : ''}|${fx ? JSON.stringify(fx) : ''}`;
  if (!noCache) {
    const c = renderCache.get(l.canvas);
    if (c && c.key === key && c.mask === (m && m.canvas)) return c.out;
  }
  let out = { canvas: m ? applyMask(l.canvas, l.x, l.y, m) : l.canvas, x: l.x, y: l.y };
  if (fx) out = applyFx(out.canvas, out.x, out.y, fx);
  if (!noCache) renderCache.set(l.canvas, { key, mask: m && m.canvas, out });
  return out;
}

// ---------- vykreslování ----------
let view, vctx, comp, cctx, raf = 0, antOffset = 0, checker = null;

export function initView(canvas) {
  view = canvas;
  vctx = view.getContext('2d');
  comp = makeCanvas(1, 1);
  cctx = comp.getContext('2d');
  new ResizeObserver(() => render()).observe(view.parentElement);
  setInterval(() => {
    if (S.doc && S.doc.selection) { antOffset = (antOffset + 1) % 8; render(); }
  }, 140);
}

export function viewSize() {
  const p = view.parentElement;
  return { w: p.clientWidth, h: p.clientHeight };
}

export function render() {
  if (raf || !view) return;
  raf = requestAnimationFrame(() => { raf = 0; draw(); });
}

export function drawLayers(ctx, d, usePreview) {
  for (const l of d.layers) {
    if (!l.visible) continue;
    ctx.globalAlpha = l.opacity;
    ctx.globalCompositeOperation = l.blend;
    const p = usePreview && S.preview && S.preview.layerId === l.id ? S.preview : null;
    if (p && p.draw) p.draw(ctx, l);
    else {
      let r;
      if (p && p.surface) {
        const s = p.surface(), tmp = { ...l };
        if (p.target === 'mask') tmp.mask = { ...l.mask, canvas: s.canvas, x: s.x, y: s.y };
        else { tmp.canvas = s.canvas; tmp.x = s.x; tmp.y = s.y; }
        r = layerRender(tmp, true);
      } else r = layerRender(l);
      ctx.drawImage(r.canvas, r.x, r.y);
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

export function flatten(d, bg) {
  const c = makeCanvas(d.w, d.h);
  const ctx = c.getContext('2d');
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, d.w, d.h); }
  drawLayers(ctx, d, false);
  return c;
}

function checkerPattern() {
  if (checker) return checker;
  const c = makeCanvas(16, 16), g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 16, 16);
  g.fillStyle = '#cccccc'; g.fillRect(0, 0, 8, 8); g.fillRect(8, 8, 8, 8);
  checker = vctx.createPattern(c, 'repeat');
  return checker;
}

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const { w, h } = viewSize();
  const W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round(h * dpr));
  if (view.width !== W || view.height !== H) {
    view.width = W; view.height = H;
    view.style.width = w + 'px'; view.style.height = h + 'px';
  }
  vctx.setTransform(1, 0, 0, 1, 0, 0);
  vctx.clearRect(0, 0, W, H);
  const d = S.doc;
  if (!d) { S.afterDraw && S.afterDraw(); return; }

  if (comp.width !== W || comp.height !== H) { comp.width = W; comp.height = H; }
  cctx.setTransform(1, 0, 0, 1, 0, 0);
  cctx.clearRect(0, 0, W, H);
  cctx.save();
  cctx.setTransform(dpr * d.zoom, 0, 0, dpr * d.zoom, dpr * d.panX, dpr * d.panY);
  cctx.beginPath(); cctx.rect(0, 0, d.w, d.h); cctx.clip();
  cctx.imageSmoothingEnabled = d.zoom < 3;
  drawLayers(cctx, d, true);
  cctx.restore();

  const x = Math.round(d.panX * dpr), y = Math.round(d.panY * dpr);
  const dw = Math.round(d.w * d.zoom * dpr), dh = Math.round(d.h * d.zoom * dpr);
  vctx.save();
  vctx.shadowColor = 'rgba(0,0,0,.5)'; vctx.shadowBlur = 12 * dpr;
  vctx.fillStyle = '#fff'; vctx.fillRect(x, y, dw, dh);
  vctx.restore();
  vctx.save();
  vctx.translate(x, y);
  vctx.fillStyle = checkerPattern();
  vctx.fillRect(0, 0, dw, dh);
  vctx.restore();
  vctx.drawImage(comp, 0, 0);

  vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (d.selection) {
    vctx.save();
    vctx.transform(d.zoom, 0, 0, d.zoom, d.panX, d.panY);
    vctx.lineWidth = 1 / d.zoom;
    vctx.strokeStyle = '#fff';
    vctx.setLineDash([]);
    vctx.stroke(d.selection.path);
    vctx.strokeStyle = '#000';
    vctx.setLineDash([4 / d.zoom, 4 / d.zoom]);
    vctx.lineDashOffset = -antOffset / d.zoom;
    vctx.stroke(d.selection.path);
    vctx.restore();
  }
  if (S.showGuides && d.guides.length) {
    vctx.save();
    vctx.strokeStyle = '#00d8ff';
    vctx.lineWidth = 1;
    for (const g of d.guides) {
      vctx.beginPath();
      if (g.axis === 'x') { const sx = Math.round(g.pos * d.zoom + d.panX) + 0.5; vctx.moveTo(sx, 0); vctx.lineTo(sx, h); }
      else { const sy = Math.round(g.pos * d.zoom + d.panY) + 0.5; vctx.moveTo(0, sy); vctx.lineTo(w, sy); }
      vctx.stroke();
    }
    vctx.restore();
  }
  if (S.overlay) { vctx.save(); S.overlay(vctx); vctx.restore(); }
  S.afterDraw && S.afterDraw();
}

// ---------- pohled ----------
export function zoomAt(z, sx, sy) {
  const d = S.doc;
  if (!d) return;
  if (sx == null) { const v = viewSize(); sx = v.w / 2; sy = v.h / 2; }
  const dx = (sx - d.panX) / d.zoom, dy = (sy - d.panY) / d.zoom;
  d.zoom = clamp(z, 0.02, 32);
  d.panX = sx - dx * d.zoom;
  d.panY = sy - dy * d.zoom;
  emit('view');
  render();
}

export function fitView(max = 1) {
  const d = S.doc;
  if (!d || !view) return;
  const v = viewSize();
  d.zoom = clamp(Math.min((v.w - 60) / d.w, (v.h - 60) / d.h, max), 0.02, 32);
  d.panX = Math.round((v.w - d.w * d.zoom) / 2);
  d.panY = Math.round((v.h - d.h * d.zoom) / 2);
  emit('view');
  render();
}
