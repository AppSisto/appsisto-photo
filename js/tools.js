// Nástroje a obsluha ukazatele nad plátnem.
import {
  S, emit, on, render, makeCanvas, activeLayer, insertLayer, newLayer, commit, withLayerCtx, surf,
  drawLayers, zoomAt, rgba, grayHex, toast, clamp, editCtx, layerRender,
} from './core.js';
import * as ops from './ops.js';
import * as sel from './select.js';

let view, stage, active = null, space = false, hover = null, prevTool = 'move', cloneSrc = null, cloneOffset = null;

const HANDLES = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
const d2s = p => ({ x: p.x * S.doc.zoom + S.doc.panX, y: p.y * S.doc.zoom + S.doc.panY });

function pt(e) {
  const r = view.getBoundingClientRect(), d = S.doc;
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  return { x: (sx - d.panX) / d.zoom, y: (sy - d.panY) / d.zoom, sx, sy };
}

function drawHandle(ctx, s) {
  ctx.fillStyle = '#fff'; ctx.strokeStyle = '#222'; ctx.lineWidth = 1; ctx.setLineDash([]);
  ctx.fillRect(s.x - 4, s.y - 4, 8, 8);
  ctx.strokeRect(s.x - 3.5, s.y - 3.5, 7, 7);
}

function hiddenLayer(l) {
  if (!l) return true;
  if (!l.visible) { toast('Aktivní vrstva je skrytá'); return true; }
  return false;
}

// Přichycení k vodítkům a okrajům dokumentu (6 px na obrazovce).
function snap(v, axis) {
  const d = S.doc, tol = 6 / d.zoom, cands = [0, axis === 'x' ? d.w : d.h];
  if (S.showGuides) d.guides.forEach(g => { if (g.axis === axis) cands.push(g.pos); });
  let best = v, bd = tol;
  for (const c of cands) { const dd = Math.abs(c - v); if (dd < bd) { bd = dd; best = c; } }
  return best;
}
const snapP = p => ({ ...p, x: snap(p.x, 'x'), y: snap(p.y, 'y') });

// ---------- ručka, lupa, kapátko ----------
const hand = {
  cursor: 'grab',
  down(p, e) { this.s = { x: e.clientX, y: e.clientY, px: S.doc.panX, py: S.doc.panY }; },
  move(p, e) {
    if (!this.s) return;
    S.doc.panX = this.s.px + e.clientX - this.s.x;
    S.doc.panY = this.s.py + e.clientY - this.s.y;
    emit('view');
    render();
  },
  up() { this.s = null; },
};

const zoom = {
  cursor: 'zoom-in',
  down(p, e) { zoomAt(S.doc.zoom * (e.altKey ? 0.5 : 2), p.sx, p.sy); },
};

function pickColor(p, toBg) {
  const c = makeCanvas(1, 1), ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.translate(-Math.floor(p.x), -Math.floor(p.y));
  drawLayers(ctx, S.doc, false);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  if (!a) return;
  const hex = '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
  if (toBg) S.bg = hex; else S.fg = hex;
  emit('color');
}

const eyedropper = {
  cursor: 'crosshair',
  down(p, e) { this.on = true; pickColor(p, e.altKey && S.tool === 'eyedropper'); },
  move(p, e) { if (this.on) pickColor(p, e.altKey && S.tool === 'eyedropper'); },
  up() { this.on = false; },
};

// ---------- přesun (vrstva, vybrané pixely, vodítka) ----------
function hitLayer(p) {
  const d = S.doc, x = Math.floor(p.x), y = Math.floor(p.y);
  for (let i = d.layers.length - 1; i >= 0; i--) {
    const l = d.layers[i];
    if (!l.visible) continue;
    const r = layerRender(l), lx = x - r.x, ly = y - r.y;
    if (lx < 0 || ly < 0 || lx >= r.canvas.width || ly >= r.canvas.height) continue;
    if (r.canvas.getContext('2d').getImageData(lx, ly, 1, 1).data[3] > 8) return l;
  }
  return null;
}

function guideAt(p) {
  const d = S.doc;
  if (!S.showGuides) return null;
  const tol = 5 / d.zoom;
  return d.guides.find(g => Math.abs((g.axis === 'x' ? p.x : p.y) - g.pos) < tol) || null;
}

// Vyjme vybrané pixely aktivní plochy do plovoucí vrstvy, kterou lze posouvat.
function startFloat(l) {
  const d = S.doc, s = surf(l), isMask = s !== l, sl = d.selection;
  const float = makeCanvas(d.w, d.h), fg = float.getContext('2d');
  if (isMask) { fg.fillStyle = '#fff'; fg.fillRect(0, 0, d.w, d.h); }
  fg.drawImage(s.canvas, s.x, s.y);
  fg.globalCompositeOperation = 'destination-in';
  fg.drawImage(sl.mask, 0, 0);
  const base = { canvas: s.canvas, x: s.x, y: s.y }, bg = editCtx(base);
  bg.globalCompositeOperation = 'destination-out';
  bg.drawImage(sl.mask, -base.x, -base.y);
  return { l, s, isMask, base, float, sel0: sl, dx: 0, dy: 0 };
}
function composeFloat(f) {
  const b = f.base;
  const x0 = Math.min(b.x, f.dx), y0 = Math.min(b.y, f.dy);
  const x1 = Math.max(b.x + b.canvas.width, f.dx + f.float.width), y1 = Math.max(b.y + b.canvas.height, f.dy + f.float.height);
  const c = makeCanvas(x1 - x0, y1 - y0), g = c.getContext('2d');
  g.drawImage(b.canvas, b.x - x0, b.y - y0);
  g.drawImage(f.float, f.dx - x0, f.dy - y0);
  return { canvas: c, x: x0, y: y0 };
}
function finishFloat(f) {
  const d = S.doc, r = composeFloat(f);
  f.s.canvas = r.canvas; f.s.x = r.x; f.s.y = r.y;
  if (!f.isMask) f.l.text = null;
  const m = makeCanvas(d.w, d.h);
  m.getContext('2d').drawImage(f.sel0.mask, f.dx, f.dy);
  const path = new Path2D();
  path.addPath(f.sel0.path, new DOMMatrix().translate(f.dx, f.dy));
  const b = f.sel0.bounds;
  d.selection = { mask: m, path, bounds: { ...b, x: b.x + f.dx, y: b.y + f.dy } };
  S.preview = null;
  commit('Přesun výběru');
}
function moveLayerBy(l, dx, dy) {
  l.x += dx; l.y += dy;
  if (l.mask) { l.mask.x += dx; l.mask.y += dy; }
}

const move = {
  cursor: 'default',
  down(p) {
    const d = S.doc;
    this.s = null; this.g = null; this.f = null;
    const g = guideAt(p);
    if (g) { this.g = g; return; }
    if (d.selection) {
      const l = activeLayer();
      if (hiddenLayer(l)) return;
      this.f = startFloat(l);
      this.f.p = p;
      S.preview = { layerId: l.id, target: this.f.isMask ? 'mask' : 'pixels', surface: () => composeFloat(this.f) };
      render();
      return;
    }
    if (S.opts.move.autoSelect) {
      const hit = hitLayer(p);
      if (hit && hit.id !== d.activeId) { d.activeId = hit.id; emit('layers'); }
    }
    const l = activeLayer();
    this.s = l ? { p, l, ox: l.x, oy: l.y, moved: false } : null;
  },
  move(p, e) {
    if (this.g) {
      this.g.pos = Math.round(this.g.axis === 'x' ? p.x : p.y);
      this.g.out = this.g.axis === 'x' ? p.sx < 0 : p.sy < 0;
      render();
      return;
    }
    const s = this.s || this.f;
    if (!s) return;
    let dx = p.x - s.p.x, dy = p.y - s.p.y;
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    dx = Math.round(dx); dy = Math.round(dy);
    if (this.f) { this.f.dx = dx; this.f.dy = dy; render(); return; }
    moveLayerBy(s.l, s.ox + dx - s.l.x, s.oy + dy - s.l.y);
    s.moved = s.l.x !== s.ox || s.l.y !== s.oy;
    render();
  },
  up() {
    if (this.g) {
      if (this.g.out) S.doc.guides = S.doc.guides.filter(x => x !== this.g);
      this.g = null;
      render();
      return;
    }
    if (this.f) {
      const f = this.f;
      this.f = null;
      if (f.dx || f.dy) finishFloat(f); else { S.preview = null; render(); }
      return;
    }
    if (this.s && this.s.moved) commit('Přesun');
    this.s = null;
  },
  draw(ctx) {
    if (!this.f || !S.doc.selection) return;
    const d = S.doc;
    ctx.transform(d.zoom, 0, 0, d.zoom, d.panX + this.f.dx * d.zoom, d.panY + this.f.dy * d.zoom);
    ctx.lineWidth = 1 / d.zoom;
    ctx.strokeStyle = '#41B654';
    ctx.setLineDash([4 / d.zoom, 4 / d.zoom]);
    ctx.stroke(this.f.sel0.path);
  },
};

// ---------- výběry ----------
const clampP = p => ({ x: clamp(p.x, 0, S.doc.w), y: clamp(p.y, 0, S.doc.h) });

function selMode(e) {
  if (e.shiftKey && e.altKey) return 'intersect';
  if (e.shiftKey) return 'add';
  if (e.altKey) return 'subtract';
  return S.opts.select.mode;
}
const MODE_LABEL = { new: '', add: ' (přidat)', subtract: ' (odečíst)', intersect: ' (průnik)' };

function finishSel(mask, mode, vpath, vbounds, label) {
  const f = S.opts.select.feather;
  if (f > 0) { mask = sel.featherMask(mask, f); vpath = null; vbounds = null; }
  S.doc.selection = sel.combine(S.doc.selection, mask, mode, vpath, vbounds);
  commit(label + MODE_LABEL[mode]);
}

function drawShapeOutline(ctx, path) {
  const d = S.doc;
  ctx.transform(d.zoom, 0, 0, d.zoom, d.panX, d.panY);
  ctx.lineWidth = 1 / d.zoom;
  ctx.strokeStyle = '#fff';
  ctx.setLineDash([]);
  ctx.stroke(path);
  ctx.strokeStyle = '#000';
  ctx.setLineDash([4 / d.zoom, 4 / d.zoom]);
  ctx.stroke(path);
}

function marquee(kind) {
  return {
    cursor: 'crosshair',
    down(p, e) {
      this.a = snapP(clampP(p));
      this.mode = selMode(e);
      this.shiftStart = e.shiftKey;
      this.shape = null;
    },
    move(p, e) {
      if (!this.a) return;
      const a = this.a, b = snapP(clampP(p));
      let w = b.x - a.x, h = b.y - a.y;
      if (e.shiftKey && !this.shiftStart) { const m = Math.min(Math.abs(w), Math.abs(h)); w = Math.sign(w) * m; h = Math.sign(h) * m; }
      const x = Math.round(Math.min(a.x, a.x + w)), y = Math.round(Math.min(a.y, a.y + h));
      const W = Math.round(Math.abs(w)), H = Math.round(Math.abs(h));
      if (W < 1 || H < 1) { this.shape = null; render(); return; }
      const path = new Path2D();
      if (kind === 'rect') path.rect(x, y, W, H);
      else path.ellipse(x + W / 2, y + H / 2, W / 2, H / 2, 0, 0, Math.PI * 2);
      this.shape = { path, bounds: { x, y, w: W, h: H } };
      render();
    },
    up() {
      if (!this.a) return;
      this.a = null;
      const sh = this.shape;
      this.shape = null;
      if (sh) finishSel(sel.maskFromPath(sh.path), this.mode, sh.path, sh.bounds, kind === 'rect' ? 'Obdélníkový výběr' : 'Eliptický výběr');
      else if (this.mode === 'new' && S.doc.selection) { S.doc.selection = null; commit('Zrušit výběr'); }
      else render();
    },
    draw(ctx) { if (this.shape) drawShapeOutline(ctx, this.shape.path); },
  };
}

const lasso = {
  cursor: 'crosshair',
  down(p, e) { this.pts = [clampP(p)]; this.mode = selMode(e); },
  move(p) { if (this.pts) { this.pts.push(clampP(p)); render(); } },
  path() {
    const path = new Path2D();
    this.pts.forEach((q, i) => (i ? path.lineTo(q.x, q.y) : path.moveTo(q.x, q.y)));
    path.closePath();
    return path;
  },
  up() {
    if (!this.pts) return;
    const pts = this.pts, path = pts.length >= 3 ? this.path() : null;
    this.pts = null;
    if (path) finishSel(sel.maskFromPath(path), this.mode, this.mode === 'new' ? path : null, null, 'Laso');
    else if (this.mode === 'new' && S.doc.selection) { S.doc.selection = null; commit('Zrušit výběr'); }
    else render();
  },
  draw(ctx) { if (this.pts && this.pts.length > 1) drawShapeOutline(ctx, this.path()); },
};

const wand = {
  cursor: 'crosshair',
  down(p, e) {
    const o = S.opts.wand, l = activeLayer();
    if (!o.allLayers && !l) return;
    const m = sel.floodMask(sel.sampleCanvas(l, o.allLayers), Math.floor(p.x), Math.floor(p.y), o.tolerance, o.contiguous);
    if (!m) return;
    finishSel(m, selMode(e), null, null, 'Kouzelná hůlka');
  },
};

// ---------- oříznutí ----------
export const crop = {
  cursor: 'crosshair',
  r: null,
  activate() {
    const d = S.doc;
    this.r = d ? { x: 0, y: 0, w: d.w, h: d.h } : null;
    this.s = null;
    if (this.r && this.ratio()) this.applyRatio();
    emit('crop');
    render();
  },
  ratio() {
    const o = S.opts.crop.ratio;
    if (o === 'free') return 0;
    if (o === 'orig') return S.doc.w / S.doc.h;
    const [a, b] = o.split(':').map(Number);
    return a / b;
  },
  applyRatio() {
    const k = this.ratio(), r = this.r;
    if (!k || !r) return;
    let w = r.w, h = w / k;
    if (h > r.h) { h = r.h; w = h * k; }
    this.r = { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h };
    emit('crop');
    render();
  },
  handleAt(p) {
    const r = this.r, tol = 9 / S.doc.zoom;
    for (const [hx, hy] of HANDLES) {
      const x = r.x + r.w * (hx + 1) / 2, y = r.y + r.h * (hy + 1) / 2;
      if (Math.abs(p.x - x) < tol && Math.abs(p.y - y) < tol) return [hx, hy];
    }
    return null;
  },
  down(p) {
    if (!this.r) this.activate();
    const r = this.r, h = this.handleAt(p);
    if (h) this.s = { mode: 'handle', h, r0: { ...r } };
    else if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) this.s = { mode: 'move', p, r0: { ...r } };
    else { const q = snapP(p); this.s = { mode: 'handle', h: [1, 1], r0: { x: q.x, y: q.y, w: 0, h: 0 } }; }
  },
  move(p) {
    const s = this.s;
    if (!s) return;
    const r0 = s.r0, k = this.ratio();
    if (s.mode === 'move') this.r = { ...r0, x: r0.x + p.x - s.p.x, y: r0.y + p.y - s.p.y };
    else {
      p = k ? p : snapP(p);
      const [hx, hy] = s.h;
      let { x, y, w, h } = r0;
      if (hx && hy) {
        const ax = hx > 0 ? r0.x : r0.x + r0.w, ay = hy > 0 ? r0.y : r0.y + r0.h;
        w = Math.abs(p.x - ax); h = Math.abs(p.y - ay);
        if (k) h = w / k;
        x = p.x < ax ? ax - w : ax; y = p.y < ay ? ay - h : ay;
      } else if (hx) {
        const ax = hx > 0 ? r0.x : r0.x + r0.w;
        w = Math.abs(p.x - ax); x = p.x < ax ? ax - w : ax;
        if (k) { h = w / k; y = r0.y + r0.h / 2 - h / 2; }
      } else {
        const ay = hy > 0 ? r0.y : r0.y + r0.h;
        h = Math.abs(p.y - ay); y = p.y < ay ? ay - h : ay;
        if (k) { w = h * k; x = r0.x + r0.w / 2 - w / 2; }
      }
      this.r = { x, y, w: Math.max(1, w), h: Math.max(1, h) };
    }
    emit('crop');
    render();
  },
  up() { this.s = null; },
  dbl() { this.commit(); },
  commit() {
    const r = this.r;
    if (!r) return;
    ops.crop(Math.round(r.x), Math.round(r.y), Math.max(1, Math.round(r.w)), Math.max(1, Math.round(r.h)));
    this.activate();
  },
  cancel() { this.activate(); },
  draw(ctx) {
    const r = this.r;
    if (!r) return;
    const a = d2s(r), w = r.w * S.doc.zoom, h = r.h * S.doc.zoom;
    ctx.fillStyle = 'rgba(0,0,0,.6)';
    ctx.beginPath();
    ctx.rect(0, 0, view.clientWidth, view.clientHeight);
    ctx.rect(a.x, a.y, w, h);
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(255,255,255,.45)'; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 3; i++) {
      ctx.moveTo(a.x + w * i / 3, a.y); ctx.lineTo(a.x + w * i / 3, a.y + h);
      ctx.moveTo(a.x, a.y + h * i / 3); ctx.lineTo(a.x + w, a.y + h * i / 3);
    }
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.strokeRect(a.x + 0.5, a.y + 0.5, w, h);
    for (const [hx, hy] of HANDLES) drawHandle(ctx, { x: a.x + w * (hx + 1) / 2, y: a.y + h * (hy + 1) / 2 });
  },
};

// ---------- štětec, guma, razítko ----------
function makeStamp(size, hardness, color) {
  const s = Math.max(1, size), c = makeCanvas(s + 2, s + 2), g = c.getContext('2d');
  const cx = (s + 2) / 2, r = s / 2;
  if (hardness >= 100) g.fillStyle = color;
  else {
    const gr = g.createRadialGradient(cx, cx, 0, cx, cx, r);
    gr.addColorStop(0, color);
    gr.addColorStop(hardness / 100, color);
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
  }
  g.beginPath(); g.arc(cx, cx, r, 0, Math.PI * 2); g.fill();
  return c;
}

function paintTool(kind) {
  const erase = kind === 'eraser', clone = kind === 'clone';
  return {
    cursor: 'crosshair',
    down(p, e) {
      const l = activeLayer(), d = S.doc;
      this.s = null;
      if (hiddenLayer(l)) return;
      if (clone && e.altKey) {
        cloneSrc = { x: p.x, y: p.y };
        cloneOffset = null;
        toast('Zdroj nastaven – teď malujte tam, kam chcete obsah zkopírovat');
        render();
        return;
      }
      if (clone && !cloneSrc) return toast('Nejdřív Alt+klikněte na místo, odkud se má kopírovat');
      const sf = surf(l), isMask = sf !== l, o = S.opts[kind];
      const x0 = Math.min(sf.x, 0), y0 = Math.min(sf.y, 0);
      const x1 = Math.max(sf.x + sf.canvas.width, d.w), y1 = Math.max(sf.y + sf.canvas.height, d.h);
      // na masce guma maluje bílou (odkrývá), štětec odstínem šedi
      const color = erase ? (isMask ? '#ffffff' : '#000000') : clone ? '#000000' : isMask ? grayHex(S.fg) : S.fg;
      const s = this.s = {
        l, sf, isMask, o, bx: x0, by: y0,
        stroke: makeCanvas(d.w, d.h), scratch: makeCanvas(x1 - x0, y1 - y0),
        masked: d.selection ? makeCanvas(d.w, d.h) : null,
        stamp: makeStamp(o.size, o.hardness, color),
        spacing: Math.max(1, o.size * 0.1), carry: 0, last: p,
      };
      s.sctx = s.stroke.getContext('2d');
      s.cctx = s.scratch.getContext('2d');
      s.carry = s.spacing;
      if (clone) {
        s.src = makeCanvas(d.w, d.h);
        const g = s.src.getContext('2d');
        if (isMask) { g.fillStyle = '#fff'; g.fillRect(0, 0, d.w, d.h); }
        g.drawImage(sf.canvas, sf.x, sf.y);
        if (!cloneOffset || !S.opts.clone.aligned) cloneOffset = { x: cloneSrc.x - p.x, y: cloneSrc.y - p.y };
        s.tmp = makeCanvas(s.stamp.width, s.stamp.height);
      }
      if (e.shiftKey && d.lastPt) { s.last = d.lastPt; s.carry = 0; this.seg(p); } else this.dab(p);
      S.preview = { layerId: l.id, target: isMask ? 'mask' : 'pixels', surface: () => { this.compose(); return { canvas: s.scratch, x: s.bx, y: s.by }; } };
      render();
    },
    dab(p) {
      const s = this.s, w = s.stamp.width, h = s.stamp.height, x = p.x - w / 2, y = p.y - h / 2;
      if (!clone) { s.sctx.drawImage(s.stamp, x, y); return; }
      const g = s.tmp.getContext('2d');
      g.globalCompositeOperation = 'copy';
      g.drawImage(s.src, -(x + cloneOffset.x), -(y + cloneOffset.y));
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(s.stamp, 0, 0);
      s.sctx.drawImage(s.tmp, x, y);
    },
    seg(p) {
      const s = this.s, a = s.last, dist = Math.hypot(p.x - a.x, p.y - a.y);
      if (!dist) return;
      let t = s.carry;
      while (t <= dist) {
        this.dab({ x: a.x + (p.x - a.x) * t / dist, y: a.y + (p.y - a.y) * t / dist });
        t += s.spacing;
      }
      s.carry = t - dist;
      s.last = p;
    },
    compose() {
      const s = this.s, c = s.cctx;
      let stroke = s.stroke;
      if (s.masked) {
        const m = s.masked.getContext('2d');
        m.globalCompositeOperation = 'copy';
        m.drawImage(s.stroke, 0, 0);
        m.globalCompositeOperation = 'destination-in';
        m.drawImage(S.doc.selection.mask, 0, 0);
        stroke = s.masked;
      }
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'copy';
      c.drawImage(s.sf.canvas, s.sf.x - s.bx, s.sf.y - s.by);
      c.globalCompositeOperation = erase && !s.isMask ? 'destination-out' : 'source-over';
      c.globalAlpha = s.o.opacity / 100;
      c.drawImage(stroke, -s.bx, -s.by);
      c.globalAlpha = 1;
    },
    move(p, e) {
      if (!this.s) return;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      if (evs.length > 1) evs.forEach(ev => this.seg(pt(ev))); else this.seg(p);
      render();
    },
    up() {
      const s = this.s;
      if (!s) return;
      this.compose();
      s.sf.canvas = s.scratch; s.sf.x = s.bx; s.sf.y = s.by;
      if (!s.isMask) s.l.text = null;
      S.preview = null;
      S.doc.lastPt = s.last;
      this.s = null;
      commit(erase ? 'Guma' : clone ? 'Razítko' : 'Štětec');
    },
    draw(ctx) {
      if (!hover) return;
      const o = S.opts[kind], r = Math.max(1.5, o.size / 2 * S.doc.zoom);
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(0,0,0,.8)';
      ctx.beginPath(); ctx.arc(hover.sx, hover.sy, r + 1, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.9)';
      ctx.beginPath(); ctx.arc(hover.sx, hover.sy, r, 0, Math.PI * 2); ctx.stroke();
      if (clone && cloneSrc) {
        const src = cloneOffset ? { x: hover.x + cloneOffset.x, y: hover.y + cloneOffset.y } : cloneSrc, q = d2s(src);
        ctx.strokeStyle = '#fff';
        ctx.beginPath(); ctx.moveTo(q.x - 7, q.y); ctx.lineTo(q.x + 7, q.y); ctx.moveTo(q.x, q.y - 7); ctx.lineTo(q.x, q.y + 7); ctx.stroke();
        ctx.strokeStyle = '#000';
        ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, Math.PI * 2); ctx.stroke();
      }
    },
  };
}

// ---------- přechod ----------
function snapAngle(a, b) {
  const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
}

const gradient = {
  cursor: 'crosshair',
  down(p) {
    this.a = null;
    if (hiddenLayer(activeLayer())) return;
    this.a = p; this.b = p;
  },
  move(p, e) { if (!this.a) return; this.b = e.shiftKey ? snapAngle(this.a, p) : p; render(); },
  up() {
    const a = this.a, b = this.b;
    this.a = null;
    render();
    if (!a) return;
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    if (dist < 2) return;
    const o = S.opts.gradient, d = S.doc, l = activeLayer();
    withLayerCtx(l, (ctx, isMask) => {
      const fg = isMask ? grayHex(S.fg) : S.fg, bg = isMask ? grayHex(S.bg) : S.bg;
      let stops = o.preset === 'fg-bg' ? [fg, bg] : o.preset === 'fg-transparent' ? [fg, rgba(fg, 0)] : ['#000000', 'rgba(0,0,0,0)'];
      if (o.reverse) stops = stops.reverse();
      const g = o.type === 'linear' ? ctx.createLinearGradient(a.x, a.y, b.x, b.y) : ctx.createRadialGradient(a.x, a.y, 0, a.x, a.y, dist);
      g.addColorStop(0, stops[0]); g.addColorStop(1, stops[1]);
      if (o.preset === 'erase' && !isMask) ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = o.opacity / 100;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, d.w, d.h);
    });
    commit(o.preset === 'erase' ? 'Zprůhlednění přechodem' : 'Přechod');
  },
  draw(ctx) {
    if (!this.a) return;
    const a = d2s(this.a), b = d2s(this.b);
    ctx.setLineDash([]);
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.lineWidth = 1; ctx.strokeStyle = '#fff'; ctx.stroke();
    drawHandle(ctx, a); drawHandle(ctx, b);
  },
};

// ---------- plechovka barvy ----------
const bucket = {
  cursor: 'crosshair',
  down(p) {
    const l = activeLayer(), d = S.doc;
    if (hiddenLayer(l)) return;
    const o = S.opts.bucket, sf = surf(l), isMask = sf !== l;
    const src = makeCanvas(d.w, d.h), g = src.getContext('2d', { willReadFrequently: true });
    if (isMask) { g.fillStyle = '#fff'; g.fillRect(0, 0, d.w, d.h); }
    g.drawImage(sf.canvas, sf.x, sf.y);
    const m = sel.floodMask(src, Math.floor(p.x), Math.floor(p.y), o.tolerance, o.contiguous);
    if (!m) return;
    const mg = m.getContext('2d');
    mg.globalCompositeOperation = 'source-in';
    mg.fillStyle = isMask ? grayHex(S.fg) : S.fg;
    mg.fillRect(0, 0, d.w, d.h);
    withLayerCtx(l, ctx => { ctx.globalAlpha = o.opacity / 100; ctx.drawImage(m, 0, 0); });
    commit('Plechovka barvy');
  },
};

// ---------- text ----------
const textPad = size => Math.ceil(size * 0.3);
const fontCss = t => `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${t.size}px ${t.font}`;
let measureCtx = null;

function measureText(t) {
  measureCtx ||= makeCanvas(1, 1).getContext('2d');
  measureCtx.font = fontCss(t);
  const lines = t.str.split('\n');
  return { lines, lh: Math.round(t.size * 1.2), tw: Math.max(1, ...lines.map(s => measureCtx.measureText(s).width)) };
}

// Vykreslí textovou vrstvu; (x, y) je levý horní roh textu v dokumentu.
export function renderText(l, x, y) {
  const t = l.text, pad = textPad(t.size), { lines, lh, tw } = measureText(t);
  const c = makeCanvas(Math.ceil(tw) + pad * 2, lh * lines.length + pad * 2), ctx = c.getContext('2d');
  ctx.font = fontCss(t);
  ctx.fillStyle = t.color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = t.align;
  const ax = t.align === 'left' ? pad : t.align === 'center' ? pad + tw / 2 : pad + tw;
  lines.forEach((s, i) => ctx.fillText(s, ax, pad + i * lh + lh / 2));
  l.canvas = c; l.x = x - pad; l.y = y - pad;
}

export const text = {
  cursor: 'text',
  ta: null,
  down(p) {
    if (this.ta) { this.commit(); return; }
    const d = S.doc;
    let hit = null;
    for (let i = d.layers.length - 1; i >= 0 && !hit; i--) {
      const x = d.layers[i];
      if (x.text && x.visible && p.x >= x.x && p.x <= x.x + x.canvas.width && p.y >= x.y && p.y <= x.y + x.canvas.height) hit = x;
    }
    if (hit) {
      const t = hit.text, pad = textPad(t.size);
      d.activeId = hit.id;
      Object.assign(S.opts.text, { font: t.font, size: t.size, bold: t.bold, italic: t.italic, align: t.align });
      S.fg = t.color;
      emit('color'); emit('layers'); emit('tool');
      this.open(hit.x + pad, hit.y + pad, hit);
    } else this.open(Math.round(p.x), Math.round(p.y), null);
  },
  open(x, y, layer) {
    const ta = this.ta = document.createElement('textarea');
    ta.className = 'text-edit';
    ta.spellcheck = false;
    ta.value = layer ? layer.text.str : '';
    ta.addEventListener('input', () => this.position());
    ta.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') this.cancel();
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) this.commit();
    });
    stage.append(ta);
    this.pos = { x, y };
    this.layer = layer;
    if (layer) S.preview = { layerId: layer.id, draw() {} };
    this.position();
    ta.focus();
    setTimeout(() => ta.focus(), 0);
    render();
  },
  position() {
    const ta = this.ta;
    if (!ta || !S.doc) return;
    const o = S.opts.text, z = S.doc.zoom, s = d2s(this.pos);
    const m = measureText({ ...o, str: ta.value || ' ' });
    Object.assign(ta.style, {
      left: s.x + 'px', top: s.y + 'px',
      font: fontCss({ ...o, size: o.size * z }), lineHeight: m.lh * z + 'px',
      color: S.fg, textAlign: o.align,
      width: Math.ceil((m.tw + o.size) * z) + 'px', height: Math.ceil(m.lh * m.lines.length * z) + 'px',
    });
  },
  commit() {
    const ta = this.ta;
    if (!ta) return;
    const str = ta.value;
    this.close();
    if (!str.trim()) { render(); return; }
    let l = this.layer;
    if (!l) { l = newLayer('', 1, 1); insertLayer(l); }
    l.text = { str, color: S.fg, ...S.opts.text };
    l.name = str.split('\n')[0].slice(0, 24);
    renderText(l, this.pos.x, this.pos.y);
    commit('Text');
  },
  cancel() { this.close(); render(); },
  close() {
    if (this.ta) this.ta.remove();
    this.ta = null;
    S.preview = null;
  },
  draw() { this.position(); },
  // Změna písma nebo barvy: přepíše rozpracovaný text nebo aktivní textovou vrstvu.
  optsChanged(color) {
    if (this.ta) return this.position();
    const l = activeLayer();
    if (!l || !l.text) return;
    const pad = textPad(l.text.size), x = l.x + pad, y = l.y + pad;
    Object.assign(l.text, S.opts.text);
    if (color) l.text.color = S.fg;
    renderText(l, x, y);
    commit(color ? 'Barva textu' : 'Formát textu');
  },
};

// ---------- tvary ----------
const shape = {
  cursor: 'crosshair',
  down(p) { this.a = snapP(p); this.b = this.a; },
  move(p, e) {
    if (!this.a) return;
    const a = this.a, kind = S.opts.shape.kind;
    if (e.shiftKey && kind === 'line') p = snapAngle(a, p);
    else if (e.shiftKey) {
      const m = Math.max(Math.abs(p.x - a.x), Math.abs(p.y - a.y));
      p = { x: a.x + Math.sign(p.x - a.x) * m, y: a.y + Math.sign(p.y - a.y) * m };
    } else p = snapP(p);
    this.b = p;
    render();
  },
  path(ctx, a, b, o, scale) {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    ctx.beginPath();
    if (o.kind === 'line') { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    else if (o.kind === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (o.radius > 0 && ctx.roundRect) ctx.roundRect(x, y, w, h, Math.min(o.radius * scale, w / 2, h / 2));
    else ctx.rect(x, y, w, h);
  },
  up() {
    const a = this.a, b = this.b, o = S.opts.shape, d = S.doc;
    this.a = null;
    render();
    if (!a || Math.hypot(b.x - a.x, b.y - a.y) < 2) return;
    const pad = o.kind === 'line' ? Math.ceil(o.width) : 1;
    const x0 = Math.floor(Math.min(a.x, b.x)) - pad, y0 = Math.floor(Math.min(a.y, b.y)) - pad;
    const x1 = Math.ceil(Math.max(a.x, b.x)) + pad, y1 = Math.ceil(Math.max(a.y, b.y)) + pad;
    const names = { rect: 'Obdélník', ellipse: 'Elipsa', line: 'Čára' };
    const l = newLayer(`${names[o.kind]} ${d.counter++}`, x1 - x0, y1 - y0, x0, y0);
    const ctx = l.canvas.getContext('2d');
    ctx.translate(-x0, -y0);
    this.path(ctx, a, b, o, 1);
    if (o.kind === 'line') { ctx.strokeStyle = S.fg; ctx.lineWidth = o.width; ctx.lineCap = 'round'; ctx.stroke(); }
    else { ctx.fillStyle = S.fg; ctx.fill(); }
    insertLayer(l);
    commit(names[o.kind]);
  },
  draw(ctx) {
    if (!this.a) return;
    const o = S.opts.shape;
    this.path(ctx, d2s(this.a), d2s(this.b), o, S.doc.zoom);
    ctx.setLineDash([]);
    if (o.kind === 'line') { ctx.strokeStyle = S.fg; ctx.lineWidth = Math.max(1, o.width * S.doc.zoom); ctx.lineCap = 'round'; ctx.stroke(); }
    else { ctx.fillStyle = rgba(S.fg, 0.6); ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke(); }
  },
};

// ---------- volná transformace ----------
export let T = null;

function tPoint(hx, hy, t = T) {
  const x = hx * t.w * t.sx / 2, y = hy * t.h * t.sy / 2, c = Math.cos(t.rot), s = Math.sin(t.rot);
  return { x: t.cx + x * c - y * s, y: t.cy + x * s + y * c };
}
function unrot(p, o, rot) {
  const dx = p.x - o.x, dy = p.y - o.y, c = Math.cos(-rot), s = Math.sin(-rot);
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

// Přenese plochu {canvas, x, y} transformací T (střed c0 → T.cx/cy, otočení, měřítko).
function transformSurface(src, t, hq) {
  if (t.sx === 1 && t.sy === 1 && t.rot === 0) {
    return { canvas: src.canvas, x: Math.round(src.x + t.cx - t.c0.x), y: Math.round(src.y + t.cy - t.c0.y) };
  }
  const cw = src.canvas.width, ch = src.canvas.height, lx = src.x - t.c0.x, ly = src.y - t.c0.y;
  const c = Math.cos(t.rot), s = Math.sin(t.rot);
  const pts = [[lx, ly], [lx + cw, ly], [lx + cw, ly + ch], [lx, ly + ch]].map(([x, y]) => {
    x *= t.sx; y *= t.sy;
    return { x: t.cx + x * c - y * s, y: t.cy + x * s + y * c };
  });
  const x0 = Math.floor(Math.min(...pts.map(p => p.x))), y0 = Math.floor(Math.min(...pts.map(p => p.y)));
  const x1 = Math.ceil(Math.max(...pts.map(p => p.x))), y1 = Math.ceil(Math.max(...pts.map(p => p.y)));
  const out = makeCanvas(x1 - x0, y1 - y0), g = out.getContext('2d');
  g.imageSmoothingQuality = hq ? 'high' : 'low';
  g.translate(t.cx - x0, t.cy - y0); g.rotate(t.rot); g.scale(t.sx, t.sy);
  g.drawImage(src.canvas, lx, ly);
  return { canvas: out, x: x0, y: y0 };
}

function transformedLayer(l, t, hq) {
  if (t.target === 'mask') return { ...l, mask: { ...l.mask, ...transformSurface(t.s0, t, hq) } };
  const r = transformSurface(t.s0, t, hq), tmp = { ...l, canvas: r.canvas, x: r.x, y: r.y };
  if (t.m0) tmp.mask = { ...l.mask, ...transformSurface(t.m0, t, hq) };
  return tmp;
}

export function startTransform() {
  const l = activeLayer();
  if (!l || T) return;
  if (hiddenLayer(l)) return;
  const sf = surf(l), isMask = sf !== l;
  let s0 = { canvas: sf.canvas, x: sf.x, y: sf.y };
  if (!isMask) {
    const b = ops.contentBounds(l.canvas);
    if (!b) return toast('Vrstva je prázdná');
    if (b.w !== l.canvas.width || b.h !== l.canvas.height) {
      const c = makeCanvas(b.w, b.h);
      c.getContext('2d').drawImage(l.canvas, -b.x, -b.y);
      s0 = { canvas: c, x: l.x + b.x, y: l.y + b.y };
    }
  }
  if (S.tool !== 'transform') prevTool = S.tool;
  setTool('transform');
  const w = s0.canvas.width, h = s0.canvas.height, c0 = { x: s0.x + w / 2, y: s0.y + h / 2 };
  T = {
    l, target: isMask ? 'mask' : 'pixels', s0, m0: !isMask && l.mask ? { canvas: l.mask.canvas, x: l.mask.x, y: l.mask.y } : null,
    w, h, c0, cx: c0.x, cy: c0.y, sx: 1, sy: 1, rot: 0, moved: false,
  };
  S.preview = {
    layerId: l.id,
    draw(ctx, layer) {
      const r = layerRender(transformedLayer(layer, T, false), true);
      ctx.drawImage(r.canvas, r.x, r.y);
    },
  };
  emit('xform');
  render();
}

export function commitTransform(keepTool) {
  if (!T) return;
  const t = T, l = t.l, pure = t.sx === 1 && t.sy === 1 && t.rot === 0;
  T = null;
  S.preview = null;
  const r = transformedLayer(l, t, true);
  l.canvas = r.canvas; l.x = r.x; l.y = r.y; l.mask = r.mask;
  if (!pure && t.target === 'pixels') l.text = null;
  if (t.moved || !pure) commit('Volná transformace'); else render();
  if (!keepTool) setTool(prevTool);
}

export function cancelTransform(keepTool) {
  if (!T) return;
  T = null;
  S.preview = null;
  render();
  if (!keepTool) setTool(prevTool);
}

const transform = {
  cursor: 'default',
  down(p) {
    if (!T) return;
    const tol = 9 / S.doc.zoom;
    this.s = null;
    for (const [hx, hy] of HANDLES) {
      const q = tPoint(hx, hy);
      if (Math.abs(p.x - q.x) < tol && Math.abs(p.y - q.y) < tol) {
        this.s = { mode: 'scale', hx, hy, A: tPoint(-hx, -hy), t0: { ...T } };
        return;
      }
    }
    const v = unrot(p, { x: T.cx, y: T.cy }, T.rot);
    if (Math.abs(v.x) <= T.w * T.sx / 2 && Math.abs(v.y) <= T.h * T.sy / 2) this.s = { mode: 'move', p, t0: { ...T } };
    else this.s = { mode: 'rot', a0: Math.atan2(p.y - T.cy, p.x - T.cx), t0: { ...T } };
  },
  move(p, e) {
    const s = this.s;
    if (!s || !T) return;
    const t0 = s.t0;
    T.moved = true;
    if (s.mode === 'move') { T.cx = t0.cx + p.x - s.p.x; T.cy = t0.cy + p.y - s.p.y; }
    else if (s.mode === 'rot') {
      let r = t0.rot + Math.atan2(p.y - T.cy, p.x - T.cx) - s.a0;
      if (e.shiftKey) r = Math.round(r / (Math.PI / 12)) * (Math.PI / 12);
      T.rot = r;
    } else {
      const v = unrot(p, s.A, t0.rot), W0 = t0.w * t0.sx, H0 = t0.h * t0.sy;
      let nw = s.hx ? Math.max(1, v.x * s.hx) : W0, nh = s.hy ? Math.max(1, v.y * s.hy) : H0;
      if (s.hx && s.hy && !e.shiftKey) { const f = Math.max(nw / W0, nh / H0); nw = W0 * f; nh = H0 * f; }
      T.sx = nw / t0.w; T.sy = nh / t0.h;
      const ox = s.hx * nw / 2, oy = s.hy * nh / 2, c = Math.cos(t0.rot), sn = Math.sin(t0.rot);
      T.cx = s.A.x + ox * c - oy * sn; T.cy = s.A.y + ox * sn + oy * c;
    }
    emit('xform');
    render();
  },
  up() { this.s = null; },
  dbl() { commitTransform(); },
  draw(ctx) {
    if (!T) return;
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([hx, hy]) => d2s(tPoint(hx, hy)));
    ctx.setLineDash([]);
    ctx.lineWidth = 1; ctx.strokeStyle = '#41B654';
    ctx.beginPath();
    pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath(); ctx.stroke();
    for (const [hx, hy] of HANDLES) drawHandle(ctx, d2s(tPoint(hx, hy)));
  },
};

// ---------- přepínání nástrojů ----------
export const tools = {
  move, marquee: marquee('rect'), ellipse: marquee('ellipse'), lasso, wand, crop, eyedropper,
  brush: paintTool('brush'), clone: paintTool('clone'), eraser: paintTool('eraser'), gradient, bucket, text, shape, hand, zoom, transform,
};

function updateCursor() {
  if (view) view.style.cursor = space ? 'grab' : (tools[S.tool].cursor || 'default');
}

export function setTool(name) {
  if (S.tool === name) return;
  const old = S.tool;
  if (old === 'transform' && T) commitTransform(true);
  if (old === 'text' && text.ta) text.commit();
  if (old === 'crop') crop.r = null;
  S.tool = name;
  if (name === 'crop') crop.activate();
  emit('tool');
  updateCursor();
  render();
}

export function setSpace(v) { space = v; updateCursor(); }

// Klávesy Enter / Escape pro rozpracované operace. Vrací true, když klávesu zpracovaly.
export function toolKey(key) {
  if (key === 'Enter') {
    if (S.tool === 'crop') { crop.commit(); return true; }
    if (T) { commitTransform(); return true; }
  }
  if (key === 'Escape') {
    if (T) { cancelTransform(); return true; }
    if (S.tool === 'crop') { crop.cancel(); return true; }
    if (text.ta) { text.cancel(); return true; }
  }
  return false;
}

export function nudge(dx, dy) {
  if (T) { T.cx += dx; T.cy += dy; T.moved = true; emit('xform'); render(); return; }
  const l = activeLayer();
  if (!l) return;
  if (S.doc.selection) {
    if (hiddenLayer(l)) return;
    const f = startFloat(l);
    f.dx = dx; f.dy = dy;
    finishFloat(f);
    return;
  }
  moveLayerBy(l, dx, dy);
  commit('Posun');
}

export function initTools(canvas) {
  view = canvas;
  stage = canvas.parentElement;
  S.overlay = ctx => { const t = tools[S.tool]; if (S.doc && t.draw) t.draw(ctx); };

  view.addEventListener('pointerdown', e => {
    if (!S.doc || (e.button !== 0 && e.button !== 1)) return;
    e.preventDefault();
    view.setPointerCapture(e.pointerId);
    if (document.activeElement && document.activeElement !== document.body && document.activeElement !== text.ta) document.activeElement.blur();
    active = e.button === 1 || space ? hand
      : e.altKey && (S.tool === 'brush' || S.tool === 'bucket' || S.tool === 'gradient' || S.tool === 'shape') ? eyedropper
        : tools[S.tool];
    active.down && active.down(pt(e), e);
  });
  view.addEventListener('pointermove', e => {
    if (!S.doc) return;
    hover = pt(e);
    emit('pointer', hover);
    if (active) active.move && active.move(hover, e);
    else if (S.tool === 'brush' || S.tool === 'eraser' || S.tool === 'clone') render();
    else if (S.tool === 'move') view.style.cursor = space ? 'grab' : guideAt(hover) ? (guideAt(hover).axis === 'x' ? 'ew-resize' : 'ns-resize') : 'default';
  });
  const end = e => {
    if (!active) return;
    const a = active;
    active = null;
    a.up && S.doc && a.up(pt(e), e);
  };
  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);
  view.addEventListener('pointerleave', () => { hover = null; render(); });
  view.addEventListener('dblclick', () => { const t = tools[S.tool]; if (S.doc && t.dbl) t.dbl(); });
  view.addEventListener('wheel', e => {
    if (!S.doc) return;
    e.preventDefault();
    const r = view.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey || e.altKey) {
      const dy = clamp(e.deltaY, -30, 30);
      zoomAt(S.doc.zoom * Math.exp(-dy * 0.012), e.clientX - r.left, e.clientY - r.top);
    } else {
      S.doc.panX -= e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      S.doc.panY -= e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      emit('view');
      render();
    }
  }, { passive: false });
  view.addEventListener('contextmenu', e => e.preventDefault());

  // Přepnutí dokumentu nebo krok v historii ruší rozpracované operace.
  on('switch', () => {
    if (T) { T = null; S.preview = null; S.tool = prevTool; emit('tool'); }
    if (text.ta) text.close();
    if (S.tool === 'crop') crop.activate();
    move.f = null;
    cloneSrc = null; cloneOffset = null;
    updateCursor();
  });
}
