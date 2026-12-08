// Výběr jako bitmapová maska dokumentu: {mask, bounds, path}.
// mask – plátno velikosti dokumentu (alfa = míra výběru), path – obrys pro „pochodující mravence“.
import { S, makeCanvas, cloneCanvas, blurCanvas, drawLayers } from './core.js';

export function maskFromPath(path) {
  const d = S.doc, c = makeCanvas(d.w, d.h), g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fill(path, 'evenodd');
  return c;
}

// Obrys masky (práh 50 %) složený z vodorovných a svislých úseků po hranách pixelů.
function trace(mask) {
  const w = mask.width, h = mask.height;
  const data = mask.getContext('2d').getImageData(0, 0, w, h).data;
  const on = new Uint8Array(w * h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0, y = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (data[i * 4 + 3] >= 128) {
        on[i] = 1;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const p = new Path2D();
  // vodorovné hrany mezi řádky y-1 a y
  for (let y = y0; y <= y1 + 1; y++) {
    let start = -1;
    for (let x = x0; x <= x1 + 1; x++) {
      const a = y > 0 && x <= x1 ? on[(y - 1) * w + x] : 0;
      const b = y < h && x <= x1 ? on[y * w + x] : 0;
      if (a !== b) { if (start < 0) start = x; }
      else if (start >= 0) { p.moveTo(start, y); p.lineTo(x, y); start = -1; }
    }
  }
  // svislé hrany mezi sloupci x-1 a x, spojované přes řádky
  const startY = new Int32Array(x1 - x0 + 2).fill(-1);
  for (let y = y0; y <= y1 + 1; y++) {
    for (let x = x0; x <= x1 + 1; x++) {
      let edge = 0;
      if (y <= y1) {
        const a = x > 0 ? on[y * w + x - 1] : 0, b = x < w ? on[y * w + x] : 0;
        edge = a !== b;
      }
      const k = x - x0;
      if (edge) { if (startY[k] < 0) startY[k] = y; }
      else if (startY[k] >= 0) { p.moveTo(x, startY[k]); p.lineTo(x, y); startY[k] = -1; }
    }
  }
  return { path: p, bounds: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
}

// Vytvoří výběr z masky; vectorPath (u obdélníku a elipsy) dá hladší obrys. Prázdná maska → null.
export function makeSelection(mask, vectorPath, vectorBounds) {
  const t = trace(mask);
  if (!t) return null;
  return { mask, path: vectorPath || t.path, bounds: vectorBounds || t.bounds };
}

// Spojí nový tvar s dosavadním výběrem: new | add | subtract | intersect.
export function combine(prev, mask, mode, vectorPath, vectorBounds) {
  if (mode === 'new' || (!prev && mode === 'add')) return makeSelection(mask, vectorPath, vectorBounds);
  if (!prev) return null;
  const m = cloneCanvas(prev.mask), g = m.getContext('2d');
  g.globalCompositeOperation = mode === 'add' ? 'source-over' : mode === 'subtract' ? 'destination-out' : 'destination-in';
  g.drawImage(mask, 0, 0);
  return makeSelection(m);
}

export function featherMask(mask, r) {
  if (r <= 0) return mask;
  return blurCanvas(mask, r * 2);
}

export function selectRect(x, y, w, h) {
  const p = new Path2D();
  p.rect(x, y, w, h);
  return makeSelection(maskFromPath(p), p, { x, y, w, h });
}

export function invertMask(sel) {
  const d = S.doc, m = makeCanvas(d.w, d.h), g = m.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, d.w, d.h);
  if (sel) { g.globalCompositeOperation = 'destination-out'; g.drawImage(sel.mask, 0, 0); }
  return m;
}

// Výběr z neprůhledných pixelů (např. Ctrl+klik na miniaturu vrstvy).
export function maskFromCanvas(canvas, x, y) {
  const d = S.doc, m = makeCanvas(d.w, d.h), g = m.getContext('2d');
  g.drawImage(canvas, x, y);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, d.w, d.h);
  return m;
}

// Plocha podobné barvy od bodu (kouzelná hůlka, plechovka). Vrací plátno-masku dokumentu nebo null.
export function floodMask(src, x, y, tol, contiguous) {
  const w = src.width, h = src.height;
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  const px = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const i0 = (y * w + x) * 4, tr = px[i0], tg = px[i0 + 1], tb = px[i0 + 2], ta = px[i0 + 3];
  const match = i => {
    const k = i * 4;
    return Math.abs(px[k] - tr) <= tol && Math.abs(px[k + 1] - tg) <= tol && Math.abs(px[k + 2] - tb) <= tol && Math.abs(px[k + 3] - ta) <= tol;
  };
  const sel = new Uint8Array(w * h);
  if (contiguous) {
    const stack = [y * w + x];
    while (stack.length) {
      const i = stack.pop();
      if (sel[i]) continue;
      if (!match(i)) { sel[i] = 2; continue; }
      sel[i] = 1;
      const cx = i % w;
      if (cx > 0) stack.push(i - 1);
      if (cx < w - 1) stack.push(i + 1);
      if (i >= w) stack.push(i - w);
      if (i < w * (h - 1)) stack.push(i + w);
    }
  } else for (let i = 0; i < w * h; i++) if (match(i)) sel[i] = 1;
  const out = new ImageData(w, h), od = out.data;
  for (let i = 0; i < w * h; i++) if (sel[i] === 1) { const k = i * 4; od[k] = od[k + 1] = od[k + 2] = od[k + 3] = 255; }
  const m = makeCanvas(w, h);
  m.getContext('2d').putImageData(out, 0, 0);
  return m;
}

// Obsah pro vzorkování: aktivní plocha vrstvy, nebo všechny viditelné vrstvy, ve velikosti dokumentu.
export function sampleCanvas(layer, all) {
  const d = S.doc, c = makeCanvas(d.w, d.h), g = c.getContext('2d', { willReadFrequently: true });
  if (all) drawLayers(g, d, false);
  else if (layer) g.drawImage(layer.canvas, layer.x, layer.y);
  return c;
}
