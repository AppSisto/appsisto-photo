// Pravítka nad a vlevo od plátna. Tažením z pravítka vznikne vodítko, tažením zpět na pravítko zmizí.
import { S, on, render, emit } from './core.js';

const STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000];
let top, left, view, pointer = null, drag = null;

function size(c) {
  const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}

function drawRuler(c, horizontal) {
  const { g, w, h } = size(c), d = S.doc;
  g.fillStyle = '#2b2b2b';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = '#1a1a1a';
  g.beginPath();
  if (horizontal) { g.moveTo(0, h - 0.5); g.lineTo(w, h - 0.5); } else { g.moveTo(w - 0.5, 0); g.lineTo(w - 0.5, h); }
  g.stroke();
  if (!d) return;
  const z = d.zoom, pan = horizontal ? d.panX : d.panY, len = horizontal ? w : h;
  const step = STEPS.find(s => s * z >= 60) || STEPS[STEPS.length - 1];
  const minor = step / (step % 5 === 0 ? 5 : step % 2 === 0 ? 2 : 1);
  const start = Math.floor(-pan / z / minor) * minor, end = (len - pan) / z;
  g.strokeStyle = '#8a8a8a';
  g.fillStyle = '#b5b5b5';
  g.font = '10px system-ui, sans-serif';
  g.beginPath();
  for (let v = start; v <= end; v += minor) {
    const s = Math.round(v * z + pan) + 0.5, major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
    const t = major ? 18 : 5;
    if (horizontal) { g.moveTo(s, h); g.lineTo(s, h - t); } else { g.moveTo(w, s); g.lineTo(w - t, s); }
    if (major) {
      const label = String(Math.round(v));
      if (horizontal) g.fillText(label, s + 3, 10);
      else { g.save(); g.translate(10, s + 3); g.rotate(-Math.PI / 2); g.textAlign = 'right'; g.fillText(label, 0, 0); g.restore(); }
    }
  }
  g.stroke();
  if (pointer) {
    const s = Math.round((horizontal ? pointer.x : pointer.y) * z + pan) + 0.5;
    g.strokeStyle = '#41B654';
    g.beginPath();
    if (horizontal) { g.moveTo(s, 0); g.lineTo(s, h); } else { g.moveTo(0, s); g.lineTo(w, s); }
    g.stroke();
  }
}

function drawAll() {
  if (!top || top.offsetParent === null) return;
  drawRuler(top, true);
  drawRuler(left, false);
}

function docPos(e) {
  const r = view.getBoundingClientRect(), d = S.doc;
  return { x: (e.clientX - r.left - d.panX) / d.zoom, y: (e.clientY - r.top - d.panY) / d.zoom, sx: e.clientX - r.left, sy: e.clientY - r.top };
}

function startDrag(e, axis) {
  if (!S.doc || e.button !== 0) return;
  e.preventDefault();
  e.target.setPointerCapture(e.pointerId);
  S.showGuides = true;
  const g = { axis, pos: 0 };
  S.doc.guides = [...S.doc.guides, g];
  drag = { g, el: e.target };
  moveDrag(e);
}
function moveDrag(e) {
  if (!drag) return;
  const p = docPos(e);
  drag.g.pos = Math.round(drag.g.axis === 'x' ? p.x : p.y);
  drag.out = drag.g.axis === 'x' ? p.sx < 0 : p.sy < 0;
  render();
}
function endDrag() {
  if (!drag) return;
  if (drag.out) S.doc.guides = S.doc.guides.filter(x => x !== drag.g);
  drag = null;
  render();
  emit('guides');
}

export function initRulers(viewCanvas) {
  view = viewCanvas;
  top = document.getElementById('rulerTop');
  left = document.getElementById('rulerLeft');
  const prev = S.afterDraw;
  S.afterDraw = () => { prev && prev(); drawAll(); };
  on('pointer', p => { pointer = p; drawAll(); });
  top.addEventListener('pointerdown', e => startDrag(e, 'y'));
  left.addEventListener('pointerdown', e => startDrag(e, 'x'));
  for (const el of [top, left]) {
    el.addEventListener('pointermove', moveDrag);
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }
}

export function setRulers(show) {
  document.getElementById('stageWrap').classList.toggle('no-rulers', !show);
  try { localStorage.setItem('rulers', show ? '1' : '0'); } catch { /* bez úložiště */ }
  render();
}
export function rulersShown() { return !document.getElementById('stageWrap').classList.contains('no-rulers'); }
