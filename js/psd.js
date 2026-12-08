// Otevírání a ukládání souborů Photoshopu (PSD) pomocí knihovny ag-psd (MIT), načítané až při potřebě.
import { makeCanvas, createDoc, newLayer, flatten, defaultFx, hasFx } from './core.js';

let lib = null;
function loadLib() {
  if (window.agPsd) return Promise.resolve(window.agPsd);
  lib ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/ag-psd.js';
    s.onload = () => res(window.agPsd);
    s.onerror = () => { lib = null; rej(new Error('Knihovnu pro PSD se nepodařilo načíst')); };
    document.head.append(s);
  });
  return lib;
}

const BLENDS = ['multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'];
const toPsdBlend = b => (b === 'source-over' ? 'normal' : b.replace('-', ' '));
const fromPsdBlend = b => { const n = (b || 'normal').replace(' ', '-'); return BLENDS.includes(n) ? n : 'source-over'; };

const hex = c => {
  if (!c) return '#000000';
  const r = c.r ?? (c.fr ?? 0) * 255, g = c.g ?? (c.fg ?? 0) * 255, b = c.b ?? (c.fb ?? 0) * 255;
  return '#' + [r, g, b].map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
};
const rgb = h => { const n = parseInt(h.slice(1), 16); return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }; };
const px = v => (typeof v === 'number' ? v : v && typeof v.value === 'number' ? v.value : 0);
const pct = v => (v == null ? 100 : v <= 1 ? Math.round(v * 100) : Math.round(v));
const first = v => (Array.isArray(v) ? v[0] : v);

function readFx(effects) {
  if (!effects || effects.disabled) return null;
  const fx = defaultFx(), sh = first(effects.dropShadow), st = first(effects.stroke);
  if (sh && sh.enabled !== false) {
    Object.assign(fx.shadow, { on: true, color: hex(sh.color), opacity: pct(sh.opacity), angle: sh.angle ?? 120, distance: px(sh.distance), size: px(sh.size) });
  }
  if (st && st.enabled !== false && (st.fillType || 'color') === 'color') {
    Object.assign(fx.stroke, { on: true, color: hex(st.color), size: Math.max(1, px(st.size)), opacity: pct(st.opacity) });
  }
  return hasFx({ fx }) ? fx : null;
}

function readMask(m, d) {
  if (!m || !m.canvas) return null;
  const left = m.left || 0, top = m.top || 0;
  if (m.defaultColor === 0) {
    // mimo obdélník masky je skryto → rozšířit na celý dokument vyplněný černou
    const x0 = Math.min(0, left), y0 = Math.min(0, top);
    const x1 = Math.max(d.w, left + m.canvas.width), y1 = Math.max(d.h, top + m.canvas.height);
    const c = makeCanvas(x1 - x0, y1 - y0), g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(m.canvas, left - x0, top - y0);
    return { canvas: c, x: x0, y: y0, enabled: !m.disabled };
  }
  return { canvas: m.canvas, x: left, y: top, enabled: !m.disabled };
}

export async function readPsdFile(file, name) {
  const ag = await loadLib();
  const psd = ag.readPsd(await file.arrayBuffer(), { skipThumbnail: true, skipLinkedFilesData: true });
  const d = createDoc(name, psd.width, psd.height, 'none');
  const walk = (children, opacity, hidden) => {
    for (const c of children) {
      const op = opacity * (c.opacity ?? 1), hid = hidden || !!c.hidden;
      if (c.children) { walk(c.children, op, hid); continue; }
      if (!c.canvas) continue;
      const l = newLayer(c.name || `Vrstva ${d.counter}`, 1, 1, c.left || 0, c.top || 0);
      l.canvas = c.canvas;
      l.opacity = op;
      l.visible = !hid;
      l.blend = fromPsdBlend(c.blendMode);
      l.mask = readMask(c.mask, d);
      l.fx = readFx(c.effects);
      d.layers.push(l);
      d.counter++;
    }
  };
  walk(psd.children || [], 1, false);
  if (!d.layers.length && psd.canvas) {
    const l = newLayer('Pozadí', 1, 1);
    l.canvas = psd.canvas;
    d.layers.push(l);
  }
  if (!d.layers.length) throw new Error('PSD neobsahuje žádné čitelné vrstvy');
  d.activeId = d.layers[d.layers.length - 1].id;
  return d;
}

function writeFx(fx) {
  if (!fx) return undefined;
  const e = {};
  if (fx.shadow.on) {
    e.dropShadow = [{
      present: true, showInDialog: true, enabled: true, blendMode: 'multiply', useGlobalLight: false,
      color: rgb(fx.shadow.color), opacity: fx.shadow.opacity / 100, angle: fx.shadow.angle,
      distance: { units: 'Pixels', value: fx.shadow.distance }, size: { units: 'Pixels', value: fx.shadow.size },
    }];
  }
  if (fx.stroke.on) {
    e.stroke = [{
      present: true, showInDialog: true, enabled: true, position: 'outside', fillType: 'color', blendMode: 'normal',
      color: rgb(fx.stroke.color), opacity: fx.stroke.opacity / 100, size: { units: 'Pixels', value: fx.stroke.size },
    }];
  }
  return Object.keys(e).length ? e : undefined;
}

function writeMask(m) {
  if (!m) return undefined;
  const c = makeCanvas(m.canvas.width, m.canvas.height), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(m.canvas, 0, 0);
  return { canvas: c, left: m.x, top: m.y, right: m.x + c.width, bottom: m.y + c.height, defaultColor: 255, disabled: !m.enabled };
}

export async function psdBlob(d) {
  const ag = await loadLib();
  const psd = {
    width: d.w, height: d.h, canvas: flatten(d),
    children: d.layers.map(l => ({
      name: l.name, canvas: l.canvas, left: l.x, top: l.y, opacity: l.opacity, hidden: !l.visible,
      blendMode: toPsdBlend(l.blend), mask: writeMask(l.mask), effects: writeFx(hasFx(l) ? l.fx : null),
    })),
  };
  const buf = ag.writePsd(psd, { generateThumbnail: false });
  return new Blob([buf], { type: 'image/vnd.adobe.photoshop' });
}
