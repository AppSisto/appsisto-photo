// Operace nad dokumentem: vrstvy, masky, výběr, geometrie obrazu, filtry, schránka, soubory.
import {
  S, makeCanvas, cloneCanvas, newLayer, createDoc, addDoc, activeLayer, insertLayer, surf,
  editCtx, withLayerCtx, selBlend, commit, flatten, toast, emitAll, render, layerRender, grayHex,
  setBlurFallback, defaultFx,
} from './core.js';
import * as sel from './select.js';
import * as psd from './psd.js';

// ---------- vrstvy ----------
export function addLayer() {
  const d = S.doc;
  const l = newLayer(`Vrstva ${d.counter++}`, d.w, d.h);
  insertLayer(l);
  commit('Nová vrstva');
  return l;
}

export function deleteLayer() {
  const d = S.doc, i = d.layers.findIndex(l => l.id === d.activeId);
  if (i < 0) return;
  if (d.layers.length <= 1) return toast('Dokument musí mít aspoň jednu vrstvu');
  d.layers.splice(i, 1);
  d.activeId = d.layers[Math.max(0, i - 1)].id;
  commit('Odstranit vrstvu');
}

function copyLayer(l, name) {
  return {
    ...newLayer(name, 1, 1), canvas: l.canvas, x: l.x, y: l.y, opacity: l.opacity, blend: l.blend,
    text: l.text ? { ...l.text } : null, mask: l.mask ? { ...l.mask } : null, fx: l.fx ? JSON.parse(JSON.stringify(l.fx)) : null,
  };
}

export function duplicateLayer() {
  const l = activeLayer();
  if (!l) return;
  insertLayer(copyLayer(l, l.name + ' kopie'));
  commit('Duplikovat vrstvu');
}

// Ctrl+J / Ctrl+Shift+J: s výběrem zkopíruje (vyjme) vybrané pixely do nové vrstvy, bez výběru duplikuje.
export function layerViaCopy(cut) {
  const d = S.doc, l = activeLayer();
  if (!l) return;
  if (!d.selection) { if (!cut) duplicateLayer(); return; }
  const b = clipBounds(d.selection.bounds);
  if (!b) return;
  const c = makeCanvas(b.w, b.h), g = c.getContext('2d');
  g.drawImage(l.canvas, l.x - b.x, l.y - b.y);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(d.selection.mask, -b.x, -b.y);
  if (cut) {
    const s = { canvas: l.canvas, x: l.x, y: l.y };
    const ctx = editCtx(s);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(d.selection.mask, -s.x, -s.y);
    l.canvas = s.canvas; l.x = s.x; l.y = s.y; l.text = null;
  }
  const n = newLayer(`Vrstva ${d.counter++}`, 1, 1);
  n.canvas = c; n.x = b.x; n.y = b.y;
  insertLayer(n);
  d.selection = null;
  commit(cut ? 'Vrstva vyjmutím' : 'Vrstva kopírováním');
}

export function mergeDown() {
  const d = S.doc, i = d.layers.findIndex(l => l.id === d.activeId);
  if (i < 1) return toast('Pod vrstvou není žádná další vrstva');
  const up = d.layers[i], lo = d.layers[i - 1];
  const ru = layerRender(up), rl = layerRender(lo);
  const x0 = Math.min(ru.x, rl.x), y0 = Math.min(ru.y, rl.y);
  const x1 = Math.max(ru.x + ru.canvas.width, rl.x + rl.canvas.width);
  const y1 = Math.max(ru.y + ru.canvas.height, rl.y + rl.canvas.height);
  const c = makeCanvas(x1 - x0, y1 - y0), ctx = c.getContext('2d');
  ctx.drawImage(rl.canvas, rl.x - x0, rl.y - y0);
  if (up.visible) {
    ctx.globalAlpha = up.opacity; ctx.globalCompositeOperation = up.blend;
    ctx.drawImage(ru.canvas, ru.x - x0, ru.y - y0);
  }
  lo.canvas = c; lo.x = x0; lo.y = y0; lo.text = null; lo.mask = null; lo.fx = null; lo.editMask = false;
  d.layers.splice(i, 1);
  d.activeId = lo.id;
  commit('Sloučit dolů');
}

export function flattenImage() {
  const d = S.doc;
  const l = newLayer('Pozadí', 1, 1);
  l.canvas = flatten(d);
  d.layers = [l];
  d.activeId = l.id;
  commit('Do jedné vrstvy');
}

export function reorderLayer(fromId, toId) {
  const d = S.doc;
  const from = d.layers.findIndex(l => l.id === fromId), to = d.layers.findIndex(l => l.id === toId);
  if (from < 0 || to < 0 || from === to) return;
  const [l] = d.layers.splice(from, 1);
  d.layers.splice(to, 0, l);
  commit('Pořadí vrstev');
}

export function shiftLayer(dir) {
  const d = S.doc, i = d.layers.findIndex(l => l.id === d.activeId), j = i + dir;
  if (i < 0 || j < 0 || j >= d.layers.length) return;
  [d.layers[i], d.layers[j]] = [d.layers[j], d.layers[i]];
  commit('Pořadí vrstev');
}

// ---------- masky a styly vrstev ----------
export function addMask(hideAll) {
  const d = S.doc, l = activeLayer();
  if (!l) return;
  if (l.mask) { l.editMask = true; emitAll(); return toast('Vrstva už masku má'); }
  const c = makeCanvas(d.w, d.h), g = c.getContext('2d');
  g.fillStyle = hideAll || d.selection ? '#000000' : '#ffffff';
  g.fillRect(0, 0, d.w, d.h);
  if (d.selection && !hideAll) {
    const w = makeCanvas(d.w, d.h), wg = w.getContext('2d');
    wg.fillStyle = '#ffffff'; wg.fillRect(0, 0, d.w, d.h);
    wg.globalCompositeOperation = 'destination-in';
    wg.drawImage(d.selection.mask, 0, 0);
    g.drawImage(w, 0, 0);
  }
  l.mask = { canvas: c, x: 0, y: 0, enabled: true };
  l.editMask = true;
  d.selection = null;
  commit('Přidat masku vrstvy');
  toast('Kreslete do masky: černá skryje, bílá odkryje, šedá zprůhlední');
}

export function deleteMask(apply) {
  const l = activeLayer();
  if (!l || !l.mask) return toast('Vrstva nemá masku');
  if (apply) {
    const r = layerRender({ ...l, fx: null, mask: { ...l.mask, enabled: true } }, true);
    l.canvas = r.canvas; l.x = r.x; l.y = r.y; l.text = null;
  }
  l.mask = null;
  l.editMask = false;
  commit(apply ? 'Použít masku vrstvy' : 'Odstranit masku vrstvy');
}

export function toggleMask() {
  const l = activeLayer();
  if (!l || !l.mask) return;
  l.mask.enabled = !l.mask.enabled;
  commit(l.mask.enabled ? 'Zapnout masku' : 'Vypnout masku');
}

export function setFx(l, fx, label = 'Styl vrstvy') {
  l.fx = fx;
  commit(label);
}
export { defaultFx };

// ---------- výplň ----------
export function fill(color) {
  const l = activeLayer(), d = S.doc;
  if (!l) return;
  withLayerCtx(l, (ctx, isMask) => { ctx.fillStyle = isMask ? grayHex(color) : color; ctx.fillRect(0, 0, d.w, d.h); });
  commit('Výplň');
}

export function clearSelection() {
  const l = activeLayer(), d = S.doc;
  if (!l || !d.selection) return;
  withLayerCtx(l, (ctx, isMask) => {
    if (isMask) ctx.fillStyle = '#000000';
    else ctx.globalCompositeOperation = 'destination-out';
    ctx.fillRect(0, 0, d.w, d.h);
  });
  commit('Vymazat');
}

// ---------- výběr ----------
export function selectAll() {
  const d = S.doc;
  d.selection = sel.selectRect(0, 0, d.w, d.h);
  commit('Vybrat vše');
}
export function deselect() {
  if (!S.doc.selection) return;
  S.doc.selection = null;
  commit('Zrušit výběr');
}
export function invertSelection() {
  const d = S.doc;
  d.selection = sel.makeSelection(sel.invertMask(d.selection));
  commit('Doplněk výběru');
}
export function featherSelection(r) {
  const d = S.doc;
  if (!d.selection) return toast('Nejdřív vytvořte výběr');
  d.selection = sel.makeSelection(sel.featherMask(d.selection.mask, r));
  commit('Prolnutí výběru');
}
export function selectLayerPixels(l, mode = 'new') {
  const d = S.doc;
  const m = sel.maskFromCanvas(l.canvas, l.x, l.y);
  d.selection = sel.combine(d.selection, m, mode);
  if (!d.selection) toast('Vrstva je prázdná');
  commit('Výběr obsahu vrstvy');
}

// ---------- geometrie obrazu ----------
function shiftAll(dx, dy) {
  S.doc.layers.forEach(l => { l.x += dx; l.y += dy; if (l.mask) { l.mask.x += dx; l.mask.y += dy; } });
}

export function crop(x, y, w, h) {
  const d = S.doc;
  shiftAll(-x, -y);
  d.guides = d.guides.map(g => ({ ...g, pos: g.pos - (g.axis === 'x' ? x : y) }));
  d.panX += x * d.zoom; d.panY += y * d.zoom;
  d.w = w; d.h = h; d.selection = null;
  commit('Oříznout');
}

function clipBounds(b) {
  const d = S.doc, x = Math.max(0, b.x), y = Math.max(0, b.y);
  const w = Math.min(d.w, b.x + b.w) - x, h = Math.min(d.h, b.y + b.h) - y;
  return w < 1 || h < 1 ? null : { x, y, w, h };
}

export function cropToSelection() {
  const d = S.doc;
  if (!d.selection) return toast('Nejdřív vytvořte výběr');
  const b = clipBounds(d.selection.bounds);
  if (b) crop(b.x, b.y, b.w, b.h);
}

export function trim() {
  const b = contentBounds(flatten(S.doc));
  if (!b) return toast('Obrázek je celý průhledný');
  if (b.w === S.doc.w && b.h === S.doc.h) return toast('Obrázek nemá průhledné okraje');
  crop(b.x, b.y, b.w, b.h);
}

function mapOne(s, fn) {
  const r = fn(s, s.canvas.width, s.canvas.height);
  const c = makeCanvas(r.w, r.h), ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  r.draw(ctx);
  s.canvas = c; s.x = r.x; s.y = r.y;
}
function mapSurfaces(fn) {
  S.doc.layers.forEach(l => { mapOne(l, fn); if (l.mask) mapOne(l.mask, fn); l.text = null; });
  S.doc.selection = null;
  S.doc.guides = [];
}

export function resizeImage(nw, nh) {
  const d = S.doc, sx = nw / d.w, sy = nh / d.h;
  mapSurfaces((s, cw, ch) => {
    const w = Math.max(1, Math.round(cw * sx)), h = Math.max(1, Math.round(ch * sy));
    return { w, h, x: Math.round(s.x * sx), y: Math.round(s.y * sy), draw: ctx => ctx.drawImage(s.canvas, 0, 0, w, h) };
  });
  d.w = nw; d.h = nh;
  commit('Velikost obrazu');
}

export function resizeCanvas(nw, nh, ax, ay) {
  const d = S.doc;
  const dx = Math.round((nw - d.w) * ax), dy = Math.round((nh - d.h) * ay);
  shiftAll(dx, dy);
  d.w = nw; d.h = nh; d.selection = null; d.guides = [];
  commit('Velikost plátna');
}

export function rotateDoc(deg) {
  const d = S.doc, W = d.w, H = d.h;
  mapSurfaces((s, cw, ch) => {
    if (deg === 90) return { w: ch, h: cw, x: H - (s.y + ch), y: s.x, draw: c => { c.translate(ch, 0); c.rotate(Math.PI / 2); c.drawImage(s.canvas, 0, 0); } };
    if (deg === -90) return { w: ch, h: cw, x: s.y, y: W - (s.x + cw), draw: c => { c.translate(0, cw); c.rotate(-Math.PI / 2); c.drawImage(s.canvas, 0, 0); } };
    return { w: cw, h: ch, x: W - (s.x + cw), y: H - (s.y + ch), draw: c => { c.translate(cw, ch); c.rotate(Math.PI); c.drawImage(s.canvas, 0, 0); } };
  });
  if (deg !== 180) { d.w = H; d.h = W; }
  commit(deg === 180 ? 'Otočit o 180°' : deg === 90 ? 'Otočit o 90° doprava' : 'Otočit o 90° doleva');
}

export function flipDoc(dir) {
  const d = S.doc;
  mapSurfaces((s, cw, ch) => dir === 'h'
    ? { w: cw, h: ch, x: d.w - (s.x + cw), y: s.y, draw: c => { c.translate(cw, 0); c.scale(-1, 1); c.drawImage(s.canvas, 0, 0); } }
    : { w: cw, h: ch, x: s.x, y: d.h - (s.y + ch), draw: c => { c.translate(0, ch); c.scale(1, -1); c.drawImage(s.canvas, 0, 0); } });
  commit(dir === 'h' ? 'Převrátit plátno vodorovně' : 'Převrátit plátno svisle');
}

// Převrátí vrstvu kolem jejího středu (i s maskou); při úpravě masky jen masku.
export function flipLayer(dir) {
  const l = activeLayer();
  if (!l) return;
  const flip = (s, cx, cy) => {
    const cw = s.canvas.width, ch = s.canvas.height, c = makeCanvas(cw, ch), ctx = c.getContext('2d');
    if (dir === 'h') { ctx.translate(cw, 0); ctx.scale(-1, 1); s.x = Math.round(2 * cx - (s.x + cw)); }
    else { ctx.translate(0, ch); ctx.scale(1, -1); s.y = Math.round(2 * cy - (s.y + ch)); }
    ctx.drawImage(s.canvas, 0, 0);
    s.canvas = c;
  };
  const s = surf(l), cx = s.x + s.canvas.width / 2, cy = s.y + s.canvas.height / 2;
  flip(s, cx, cy);
  if (s === l) { l.text = null; if (l.mask) flip(l.mask, cx, cy); }
  commit(dir === 'h' ? 'Převrátit vodorovně' : 'Převrátit svisle');
}

// Ohraničení neprůhledných pixelů plátna; null, když je prázdné.
export function contentBounds(canvas) {
  const w = canvas.width, h = canvas.height;
  const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3]) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// ---------- filtry a přizpůsobení ----------
// Pixely aktivní plochy (u masky podložené bílou, protože průhledná místa masky znamenají bílou).
export function readPixels(l) {
  const s = surf(l);
  if (s === l) return s.canvas.getContext('2d').getImageData(0, 0, s.canvas.width, s.canvas.height);
  const c = makeCanvas(s.canvas.width, s.canvas.height), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(s.canvas, 0, 0);
  return g.getImageData(0, 0, c.width, c.height);
}

// Z upravených pixelů udělá nové plátno plochy (mimo výběr zůstane původní obraz).
export function filtered(l, img) {
  const s = surf(l), t = makeCanvas(img.width, img.height);
  t.getContext('2d').putImageData(img, 0, 0);
  return selBlend(s.canvas, t, s.x, s.y);
}

export function applyFilter(fn, label, params) {
  const l = activeLayer();
  if (!l) return;
  const img = readPixels(l);
  fn(img, params);
  const s = surf(l);
  s.canvas = filtered(l, img);
  if (s === l) l.text = null;
  commit(label);
}

const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

export function fxInvert(img) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; }
}

export function fxDesaturate(img) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = lum(d, i);
}

export function fxSepia(img) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    d[i] = 0.393 * r + 0.769 * g + 0.189 * b;
    d[i + 1] = 0.349 * r + 0.686 * g + 0.168 * b;
    d[i + 2] = 0.272 * r + 0.534 * g + 0.131 * b;
  }
}

function applyLut(img, lr, lg = lr, lb = lr) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = lr[d[i]]; d[i + 1] = lg[d[i + 1]]; d[i + 2] = lb[d[i + 2]]; }
}

export function fxBrightnessContrast(img, { b, c }) {
  const C = c * 2.55, f = (259 * (C + 255)) / (255 * (259 - C));
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = f * (i - 128) + 128 + b * 2.55;
  applyLut(img, lut);
}

function levelsLut(inB, inW, gamma, outB, outW) {
  const lut = new Uint8ClampedArray(256), span = Math.max(1, inW - inB);
  for (let i = 0; i < 256; i++) {
    const t = Math.min(1, Math.max(0, (i - inB) / span));
    lut[i] = outB + (outW - outB) * Math.pow(t, 1 / gamma);
  }
  return lut;
}

export function fxLevels(img, { inB, gamma, inW, outB, outW }) {
  applyLut(img, levelsLut(inB, inW, Math.max(0.1, gamma), outB, outW));
}

// Automatické tóny: každý kanál roztáhne tak, aby 0,5 % nejtmavších a nejsvětlejších pixelů bylo černých/bílých.
export function fxAutoTone(img) {
  const d = img.data, hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 8) continue;
    hist[0][d[i]]++; hist[1][d[i + 1]]++; hist[2][d[i + 2]]++; n++;
  }
  if (!n) return;
  const cut = n * 0.005;
  const luts = hist.map(h => {
    let lo = 0, hi = 255, acc = 0;
    while (lo < 255 && (acc += h[lo]) <= cut) lo++;
    acc = 0;
    while (hi > 0 && (acc += h[hi]) <= cut) hi--;
    return hi > lo ? levelsLut(lo, hi, 1, 0, 255) : levelsLut(0, 255, 1, 0, 255);
  });
  applyLut(img, ...luts);
}

function hue2rgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

export function fxHueSat(img, { h, s, l }) {
  const d = img.data, hs = h / 360, sm = s / 100, lm = l / 100;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    let r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
    let H = 0, Sa = 0, L = (mx + mn) / 2;
    if (dd) {
      Sa = L > 0.5 ? dd / (2 - mx - mn) : dd / (mx + mn);
      H = mx === r ? (g - b) / dd + (g < b ? 6 : 0) : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
      H /= 6;
    }
    H = (H + hs + 1) % 1;
    Sa = Math.min(1, Math.max(0, Sa * (1 + sm)));
    L = lm > 0 ? L + (1 - L) * lm : L * (1 + lm);
    if (!Sa) r = g = b = L;
    else {
      const q = L < 0.5 ? L * (1 + Sa) : L + Sa - L * Sa, p = 2 * L - q;
      r = hue2rgb(p, q, H + 1 / 3); g = hue2rgb(p, q, H); b = hue2rgb(p, q, H - 1 / 3);
    }
    d[i] = r * 255; d[i + 1] = g * 255; d[i + 2] = b * 255;
  }
}

// Teplota (modrá ↔ oranžová) a nádech (zelená ↔ purpurová).
export function fxTemperature(img, { t, tint }) {
  const d = img.data, k = t * 0.6, m = tint * 0.6;
  for (let i = 0; i < d.length; i += 4) {
    d[i] += k + m * 0.5; d[i + 1] -= m; d[i + 2] += -k + m * 0.5;
  }
}

function blurPass(src, dst, w, h, r, horizontal) {
  const n = horizontal ? w : h, m = horizontal ? h : w;
  const step = horizontal ? 1 : w, lstep = horizontal ? w : 1, win = 2 * r + 1;
  for (let j = 0; j < m; j++) {
    const base = j * lstep;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[base + Math.min(n - 1, Math.max(0, k)) * step];
    for (let i = 0; i < n; i++) {
      dst[base + i * step] = sum / win;
      sum += src[base + Math.min(n - 1, i + r + 1) * step] - src[base + Math.max(0, i - r) * step];
    }
  }
}

function blurChannel(a, b, w, h, r) {
  for (let k = 0; k < 3; k++) { blurPass(a, b, w, h, r, true); blurPass(b, a, w, h, r, false); }
}

// Gaussovské rozostření (3× box blur) s přednásobenou alfou.
export function fxBlur(img, { r }) {
  const d = img.data, w = img.width, h = img.height, n = w * h;
  const rr = Math.max(1, Math.round(r / 2));
  const alpha0 = new Uint8Array(n);
  const A = new Float32Array(n), B = new Float32Array(n), ch = new Float32Array(n);
  for (let i = 0; i < n; i++) { alpha0[i] = d[i * 4 + 3]; A[i] = alpha0[i]; }
  blurChannel(A, B, w, h, rr);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) ch[i] = d[i * 4 + c] * alpha0[i];
    blurChannel(ch, B, w, h, rr);
    for (let i = 0; i < n; i++) d[i * 4 + c] = A[i] > 0.001 ? ch[i] / A[i] : 0;
  }
  for (let i = 0; i < n; i++) d[i * 4 + 3] = A[i];
}
setBlurFallback(fxBlur);

export function fxSharpen(img, { a }) {
  const d = img.data, w = img.width, h = img.height, k = a / 100;
  const s = new Uint8ClampedArray(d);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        d[i + c] = s[i + c] * (1 + 4 * k) - k * (s[i + c - 4] + s[i + c + 4] + s[i + c - w * 4] + s[i + c + w * 4]);
      }
    }
  }
}

export function fxEmboss(img) {
  const d = img.data, w = img.width, h = img.height, s = new Uint8ClampedArray(d);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4, a = i - w * 4 - 4, b = i + w * 4 + 4;
      const v = 128 + (lum(s, b) - lum(s, a)) * 1.5;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  }
}

export function fxNoise(img, { amount, mono }) {
  const d = img.data, k = amount * 2.55;
  for (let i = 0; i < d.length; i += 4) {
    if (mono) { const n = (Math.random() - 0.5) * k; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
    else { d[i] += (Math.random() - 0.5) * k; d[i + 1] += (Math.random() - 0.5) * k; d[i + 2] += (Math.random() - 0.5) * k; }
  }
}

export function fxPixelate(img, { size }) {
  const d = img.data, w = img.width, h = img.height, s = Math.max(2, Math.round(size));
  for (let by = 0; by < h; by += s) {
    for (let bx = 0; bx < w; bx += s) {
      const ex = Math.min(w, bx + s), ey = Math.min(h, by + s);
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) {
        const i = (y * w + x) * 4; r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3]; n++;
      }
      r /= n; g /= n; b /= n; a /= n;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) {
        const i = (y * w + x) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a;
      }
    }
  }
}

export function fxVignette(img, { amount, size }) {
  const d = img.data, w = img.width, h = img.height, cx = w / 2, cy = h / 2;
  const maxR = Math.hypot(cx, cy), inner = maxR * (size / 100), k = amount / 100;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const r = Math.hypot(x - cx, y - cy);
      if (r <= inner) continue;
      const t = Math.min(1, (r - inner) / Math.max(1, maxR - inner)), f = 1 - k * t * t;
      const i = (y * w + x) * 4;
      d[i] *= f; d[i + 1] *= f; d[i + 2] *= f;
    }
  }
}

// ---------- schránka ----------
export function copy(cut) {
  const d = S.doc, l = activeLayer();
  if (!l) return;
  const b = d.selection ? clipBounds(d.selection.bounds) : { x: 0, y: 0, w: d.w, h: d.h };
  if (!b) return;
  const c = makeCanvas(b.w, b.h), ctx = c.getContext('2d');
  ctx.drawImage(l.canvas, l.x - b.x, l.y - b.y);
  if (d.selection) { ctx.globalCompositeOperation = 'destination-in'; ctx.drawImage(d.selection.mask, -b.x, -b.y); }
  S.clipboard = { canvas: c, x: b.x, y: b.y };
  try {
    c.toBlob(blob => {
      if (blob && navigator.clipboard && window.ClipboardItem) {
        navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {});
      }
    });
  } catch { /* systémová schránka není dostupná */ }
  if (cut) {
    const s = { canvas: l.canvas, x: l.x, y: l.y }, g = editCtx(s);
    g.globalCompositeOperation = 'destination-out';
    if (d.selection) g.drawImage(d.selection.mask, -s.x, -s.y);
    else g.fillRect(-s.x, -s.y, d.w, d.h);
    l.canvas = s.canvas; l.x = s.x; l.y = s.y; l.text = null;
    commit('Vyjmout');
  } else toast('Zkopírováno');
}

export function pasteInternal() {
  if (!S.clipboard || !S.doc) return false;
  const d = S.doc, cb = S.clipboard;
  const l = newLayer(`Vrstva ${d.counter++}`, 1, 1);
  l.canvas = cb.canvas;
  const inside = cb.x < d.w && cb.y < d.h;
  l.x = inside ? cb.x : Math.round((d.w - cb.canvas.width) / 2);
  l.y = inside ? cb.y : Math.round((d.h - cb.canvas.height) / 2);
  insertLayer(l);
  commit('Vložit');
  return true;
}

// Vloží obrázek (ze systémové schránky nebo souboru). Stejně velký obrázek jako
// interní schránka = naše vlastní kopie, vloží se přesně na původní místo.
export async function pasteBlob(blob) {
  const bmp = await createImageBitmap(blob);
  const cb = S.clipboard;
  if (S.doc && cb && cb.canvas.width === bmp.width && cb.canvas.height === bmp.height) return pasteInternal();
  if (!S.doc) return openBitmap(bmp, 'Bez názvu');
  placeBitmap(bmp, null, 'Vložit');
}

export async function pasteFromMenu() {
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find(t => t.startsWith('image/'));
      if (type) return pasteBlob(await it.getType(type));
    }
  } catch { /* bez oprávnění – zkusíme interní schránku */ }
  if (!pasteInternal()) toast('Schránka neobsahuje obrázek');
}

// ---------- soubory ----------
const baseName = n => n.replace(/\.[^.]+$/, '');

function openBitmap(bmp, name) {
  const d = createDoc(name, bmp.width, bmp.height, 'none');
  const l = newLayer('Pozadí', bmp.width, bmp.height);
  l.canvas.getContext('2d').drawImage(bmp, 0, 0);
  d.layers.push(l);
  d.activeId = l.id;
  addDoc(d, 'Otevřít');
}

export function placeBitmap(bmp, name, label = 'Vložit obrázek') {
  const d = S.doc;
  const s = Math.min(1, d.w / bmp.width, d.h / bmp.height);
  const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
  const l = newLayer(name || `Vrstva ${d.counter++}`, w, h, Math.round((d.w - w) / 2), Math.round((d.h - h) / 2));
  const ctx = l.canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  insertLayer(l);
  commit(label);
}

export async function openFiles(files, place = false) {
  for (const f of files) {
    try {
      if (/\.asphoto$/i.test(f.name)) { await loadProject(f); continue; }
      if (/\.psd$/i.test(f.name)) {
        toast(`Otevírám ${f.name}…`);
        const d = await psd.readPsdFile(f, baseName(f.name));
        addDoc(d, 'Otevřít PSD');
        d.dirty = false;
        continue;
      }
      const bmp = await createImageBitmap(f);
      if (place && S.doc) placeBitmap(bmp, baseName(f.name));
      else openBitmap(bmp, baseName(f.name));
    } catch (e) {
      console.error(e);
      toast(`Soubor „${f.name}“ se nepodařilo otevřít`);
    }
  }
}

async function saveBlob(blob, name, description, mime, ext) {
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description, accept: { [mime]: [ext] } }] });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return true;
}

const FORMATS = {
  png: { mime: 'image/png', ext: '.png', label: 'Obrázek PNG' },
  jpeg: { mime: 'image/jpeg', ext: '.jpg', label: 'Obrázek JPEG' },
  webp: { mime: 'image/webp', ext: '.webp', label: 'Obrázek WebP' },
  pdf: { mime: 'application/pdf', ext: '.pdf', label: 'Dokument PDF' },
  psd: { mime: 'image/vnd.adobe.photoshop', ext: '.psd', label: 'Photoshop PSD' },
};

// Jednostránkové PDF s obrázkem přes celou stránku (JPEG uvnitř, 96 px = 1 palec).
async function pdfBlob(canvas, quality) {
  const jpgBlob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
  if (!jpgBlob) return null;
  const jpg = new Uint8Array(await jpgBlob.arrayBuffer());
  const w = canvas.width, h = canvas.height, pw = +(w * 0.75).toFixed(2), ph = +(h * 0.75).toFixed(2);
  const enc = new TextEncoder(), parts = [], offs = [];
  let len = 0;
  const push = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
  const obj = (n, ...body) => { offs[n] = len; push(`${n} 0 obj\n`); body.forEach(push); push('\nendobj\n'); };
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
  push('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  obj(4, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream');
  obj(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  const xref = len;
  push('xref\n0 6\n0000000000 65535 f \n');
  for (let n = 1; n <= 5; n++) push(`${String(offs[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

// Výsledný obrázek dokumentu, volitelně zmenšený na šířku `width` (Uložit pro web).
function exportCanvas(fmt, width) {
  const d = S.doc, c = flatten(d, fmt === 'jpeg' || fmt === 'pdf' ? '#ffffff' : null);
  if (!width || width >= d.w) return c;
  const h = Math.max(1, Math.round(d.h * width / d.w)), o = makeCanvas(width, h), g = o.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(c, 0, 0, width, h);
  return o;
}

export async function imageBlob(fmt, quality, width) {
  if (fmt === 'psd') return psd.psdBlob(S.doc);
  const c = exportCanvas(fmt, width);
  if (fmt === 'pdf') return pdfBlob(c, quality);
  return new Promise(r => c.toBlob(r, FORMATS[fmt].mime, quality));
}

export async function exportImage(fmt, quality, width) {
  const d = S.doc, f = FORMATS[fmt];
  let blob;
  try { blob = await imageBlob(fmt, quality, width); } catch (e) { console.error(e); }
  if (!blob) return toast('Uložení se nezdařilo');
  if (await saveBlob(blob, d.name + f.ext, f.label, f.mime, f.ext)) {
    d.dirty = false;
    emitAll();
    toast(`Uloženo jako ${f.ext.slice(1).toUpperCase()}`);
  }
}

export async function saveProject() {
  const d = S.doc;
  const data = {
    app: 'appsisto-photo', v: 2, name: d.name, w: d.w, h: d.h, counter: d.counter, guides: d.guides,
    layers: d.layers.map(l => ({
      name: l.name, x: l.x, y: l.y, opacity: l.opacity, blend: l.blend, visible: l.visible, text: l.text, fx: l.fx,
      active: l.id === d.activeId, data: l.canvas.toDataURL('image/png'),
      mask: l.mask ? { x: l.mask.x, y: l.mask.y, enabled: l.mask.enabled, data: l.mask.canvas.toDataURL('image/png') } : null,
    })),
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  if (await saveBlob(blob, d.name + '.asphoto', 'Projekt AppSisto Photo', 'application/json', '.asphoto')) {
    d.dirty = false;
    emitAll();
    toast('Projekt uložen');
  }
}

async function canvasFromUrl(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = makeCanvas(img.naturalWidth, img.naturalHeight);
  c.getContext('2d').drawImage(img, 0, 0);
  return c;
}

async function loadProject(file) {
  const data = JSON.parse(await file.text());
  if (data.app !== 'appsisto-photo') throw new Error('Neznámý formát projektu');
  const d = createDoc(data.name || baseName(file.name), data.w, data.h, 'none');
  d.counter = data.counter || data.layers.length + 1;
  d.guides = data.guides || [];
  for (const ld of data.layers) {
    const l = newLayer(ld.name, 1, 1, ld.x, ld.y);
    l.canvas = await canvasFromUrl(ld.data);
    l.opacity = ld.opacity; l.blend = ld.blend; l.visible = ld.visible; l.text = ld.text || null; l.fx = ld.fx || null;
    if (ld.mask) l.mask = { canvas: await canvasFromUrl(ld.mask.data), x: ld.mask.x, y: ld.mask.y, enabled: ld.mask.enabled };
    d.layers.push(l);
    if (ld.active) d.activeId = l.id;
  }
  if (!d.activeId && d.layers.length) d.activeId = d.layers[d.layers.length - 1].id;
  addDoc(d, 'Otevřít');
  d.dirty = false;
}

export { editCtx, render, cloneCanvas };
