// Canvas notes-over-time view: salience heatmap, dominant-note outlines,
// playhead/cursor, scroll + zoom, and an overview strip for navigation.

import { midiToName, isSharp } from './notes.js';
import { pickNotes, DEFAULT_DISPLAY } from './display.js';

const KEY_W = 52;
const RULER_H = 20;
const OVERVIEW_H = 36;
const GAP = 6;
const OPEN_STRINGS = new Set([40, 45, 50, 55, 59, 64]); // E2 A2 D3 G3 B3 E4
const LEVEL_RANGE = 0.3;   // Level slider at +/-1 shifts colours by 30% of the scale (~13 dB)
const UNDETECTED = 0.25;   // brightness kept by undetected notes in "detected only" mode

// Dark-to-bright colour ramp for the heatmap.
const STOPS = [
  [0.0, [12, 12, 20]],
  [0.35, [52, 22, 94]],
  [0.6, [168, 44, 108]],
  [0.8, [240, 108, 60]],
  [1.0, [252, 236, 160]],
];
const LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let j = 0;
    while (j < STOPS.length - 2 && x > STOPS[j + 1][0]) j++;
    const [x0, c0] = STOPS[j];
    const [x1, c1] = STOPS[j + 1];
    const u = Math.min(1, Math.max(0, (x - x0) / (x1 - x0)));
    for (let k = 0; k < 3; k++) lut[i * 3 + k] = c0[k] + (c1[k] - c0[k]) * u;
  }
  return lut;
})();

function formatTime(sec) {
  if (sec == null || !isFinite(sec)) return '--:--';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}
export { formatTime };

export class PianoRoll {
  constructor(container) {
    this.container = container;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'roll-canvas';
    this.canvas.tabIndex = 0;
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    this.data = null;
    this.viewStart = 0;      // first visible frame (float)
    this.framesPerPx = 1;
    this.playhead = null;    // seconds (capture time)
    this.cursor = null;      // frame index
    this.hover = null;       // { frame, note }
    this.follow = true;
    this.timeLabel = (t) => t;
    this.onSeek = null;      // (seconds) => void
    this.onCursor = null;    // (frame) => void
    this.onKeyClick = null;  // (midi) => void
    this.pressed = null;     // note index flashed after a key click
    this.setDisplay(DEFAULT_DISPLAY);

    this.heat = document.createElement('canvas');
    this.overview = document.createElement('canvas');

    this.bindEvents();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  setData(data, timeLabel = (t) => t) {
    this.data = data;
    this.timeLabel = timeLabel;
    this.cursor = 0;
    this.viewStart = 0;
    const secondsVisible = Math.min(15, data.frameCount * data.frameDuration);
    this.framesPerPx = Math.max(0.05, secondsVisible / data.frameDuration / this.rollW);
    this.computeShown();
    this.buildOverview();
    this.draw();
  }

  // Note band, linear-to-curved colouring (gamma on the 0..1 salience),
  // level shift, and whether to outline / fade undetected notes.
  setDisplay({ lo, hi, gamma, shift = 0, outlines = true, detectedOnly = false }) {
    this.display = { lo, hi, gamma, shift, outlines, detectedOnly };
    this.curve = new Uint8Array(256);
    for (let i = 1; i < 256; i++) {
      const x = Math.min(1, Math.max(0, i / 255 + shift * LEVEL_RANGE));
      this.curve[i] = Math.round(x ** gamma * 255);
    }
    if (this.data) {
      this.computeShown();
      this.buildOverview();
    }
    this.draw();
  }

  // rel (0..1] of every note the readout would list, per frame; 0 = not shown.
  computeShown() {
    const d = this.data;
    this.shown = new Float32Array(d.frameCount * d.noteCount);
    for (let f = 0; f < d.frameCount; f++) {
      for (const p of pickNotes(d, f, this.display)) this.shown[f * d.noteCount + p.n] = p.rel;
    }
  }

  clear() {
    this.data = null;
    this.draw();
  }

  get rollW() { return Math.max(1, this.width - KEY_W); }
  get rollH() { return Math.max(1, this.height - RULER_H - OVERVIEW_H - GAP); }
  get visibleFrames() { return this.rollW * this.framesPerPx; }

  frameToX(f) { return KEY_W + (f - this.viewStart) / this.framesPerPx; }
  xToFrame(x) { return this.viewStart + (x - KEY_W) * this.framesPerPx; }
  rowH() { return this.rollH / this.data.noteCount; }
  noteToY(n) { return RULER_H + (this.data.noteCount - 1 - n) * this.rowH(); }
  yToNote(y) { return this.data.noteCount - 1 - Math.floor((y - RULER_H) / this.rowH()); }

  resize() {
    const rect = this.container.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = Math.max(200, rect.width);
    this.height = Math.max(240, rect.height);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    if (this.data) this.buildOverview();
    this.draw();
  }

  clampView() {
    if (!this.data) return;
    const total = this.data.frameCount;
    const minFpp = 0.05;
    const maxFpp = Math.max(minFpp, total / this.rollW);
    this.framesPerPx = Math.min(maxFpp, Math.max(minFpp, this.framesPerPx));
    this.viewStart = Math.min(Math.max(0, total - this.visibleFrames), Math.max(0, this.viewStart));
  }

  zoomAt(x, factor) {
    const anchor = this.xToFrame(x);
    this.framesPerPx *= factor;
    this.clampView();
    this.viewStart = anchor - (x - KEY_W) * this.framesPerPx;
    this.clampView();
    this.draw();
  }

  setPlayhead(seconds) {
    this.playhead = seconds;
    if (this.data && seconds != null && this.follow) {
      const f = seconds / this.data.frameDuration;
      const end = this.viewStart + this.visibleFrames;
      if (f < this.viewStart || f > end) {
        this.viewStart = f - this.visibleFrames * 0.1;
        this.clampView();
      }
    }
    this.draw();
  }

  setCursor(frame, { seek = true } = {}) {
    if (!this.data) return;
    this.cursor = Math.max(0, Math.min(this.data.frameCount - 1, Math.round(frame)));
    const end = this.viewStart + this.visibleFrames;
    if (this.cursor < this.viewStart || this.cursor > end) {
      this.viewStart = this.cursor - this.visibleFrames / 2;
      this.clampView();
    }
    this.onCursor?.(this.cursor);
    if (seek) this.onSeek?.(this.cursor * this.data.frameDuration);
    this.draw();
  }

  // --- rendering ---------------------------------------------------------

  buildOverview() {
    const d = this.data;
    const w = Math.max(1, Math.round(this.rollW * this.dpr));
    this.overview.width = w;
    this.overview.height = d.noteCount;
    const img = this.overview.getContext('2d').createImageData(w, d.noteCount);
    this.paintColumns(img, 0, d.frameCount / w);
    this.overview.getContext('2d').putImageData(img, 0, 0);
  }

  // Max-pool salience into pixel columns so zooming out never drops notes.
  paintColumns(img, startFrame, framesPerCol) {
    const d = this.data;
    const { width, height } = img;
    const px = img.data;
    const fade = this.display.detectedOnly;
    for (let x = 0; x < width; x++) {
      const f0 = Math.floor(startFrame + x * framesPerCol);
      const f1 = Math.max(f0 + 1, Math.floor(startFrame + (x + 1) * framesPerCol));
      for (let n = 0; n < height; n++) {
        let v = 0;
        let detected = false;
        if (f0 >= 0 && f0 < d.frameCount) {
          for (let f = f0; f < f1 && f < d.frameCount; f++) {
            const s = d.salience[f * d.noteCount + n];
            if (s > v) v = s;
            if (this.shown[f * d.noteCount + n] > 0) detected = true;
          }
        }
        let c = this.curve[Math.round(v * 255)];
        if (fade && !detected) c = Math.round(c * UNDETECTED);
        const li = c * 3;
        const o = ((height - 1 - n) * width + x) * 4;
        px[o] = LUT[li]; px[o + 1] = LUT[li + 1]; px[o + 2] = LUT[li + 2]; px[o + 3] = 255;
      }
    }
  }

  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  render() {
    const { ctx, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = getComputedStyle(this.canvas).getPropertyValue('--roll-bg').trim() || '#0c0c14';
    ctx.fillRect(0, 0, this.width, this.height);

    if (!this.data) {
      ctx.fillStyle = '#8a8aa0';
      ctx.font = '14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Load a song to see its notes over time', this.width / 2, this.height / 2);
      return;
    }

    this.clampView();
    this.renderHeat();
    this.renderGrid();
    this.renderTopNotes();
    this.renderKeys();
    this.renderBand();
    this.renderRuler();
    this.renderMarkers();
    this.renderOverview();
  }

  renderHeat() {
    const d = this.data;
    const w = Math.max(1, Math.round(this.rollW * this.dpr));
    if (this.heat.width !== w || this.heat.height !== d.noteCount) {
      this.heat.width = w;
      this.heat.height = d.noteCount;
    }
    const hctx = this.heat.getContext('2d');
    const img = hctx.createImageData(w, d.noteCount);
    this.paintColumns(img, this.viewStart, this.framesPerPx / this.dpr);
    hctx.putImageData(img, 0, 0);
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.drawImage(this.heat, KEY_W, RULER_H, this.rollW, this.rollH);
  }

  renderGrid() {
    const { ctx, data: d } = this;
    const rh = this.rowH();
    for (let n = 0; n < d.noteCount; n++) {
      const midi = d.midiMin + n;
      const y = Math.round(this.noteToY(n) + rh) + 0.5;
      const isC = midi % 12 === 0;
      ctx.strokeStyle = isC ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.05)';
      ctx.beginPath();
      ctx.moveTo(KEY_W, y);
      ctx.lineTo(this.width, y);
      ctx.stroke();
    }
  }

  // Outline the notes the readout would list, so the two always agree.
  renderTopNotes() {
    const { ctx, data: d } = this;
    if (!this.display.outlines) return;
    const rh = this.rowH();
    const f0 = Math.max(0, Math.floor(this.viewStart));
    const f1 = Math.min(d.frameCount, Math.ceil(this.viewStart + this.visibleFrames) + 1);

    ctx.lineWidth = 1.5;
    for (let n = 0; n < d.noteCount; n++) {
      const y = this.noteToY(n);
      let runStart = -1;
      let runRel = 0;
      for (let f = f0; f <= f1; f++) {
        const r = f < f1 ? this.shown[f * d.noteCount + n] : 0;
        if (r > 0) {
          if (runStart < 0) { runStart = f; runRel = r; } else runRel = Math.max(runRel, r);
        } else if (runStart >= 0) {
          const x0 = this.frameToX(runStart - 0.5);
          const x1 = this.frameToX(f - 0.5);
          ctx.strokeStyle = `rgba(110, 231, 255, ${0.35 + 0.65 * runRel})`;
          ctx.strokeRect(Math.max(KEY_W, x0) + 0.5, y + 0.5, Math.max(1, x1 - x0 - 1), Math.max(1, rh - 1));
          runStart = -1;
        }
      }
    }
  }

  renderKeys() {
    const { ctx, data: d } = this;
    const rh = this.rowH();
    ctx.font = `${Math.min(11, Math.max(8, rh - 2))}px system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let n = 0; n < d.noteCount; n++) {
      const midi = d.midiMin + n;
      const y = this.noteToY(n);
      const sharp = isSharp(midi);
      const hovered = this.hover?.note === n;
      const pressed = this.pressed === n;
      ctx.fillStyle = pressed ? '#ffd60a' : hovered ? '#6ee7ff' : sharp ? '#22222e' : '#d8d8e2';
      ctx.fillRect(0, y, KEY_W - 2, rh - (sharp ? 0 : 0.5));
      if (OPEN_STRINGS.has(midi)) {
        ctx.fillStyle = '#e8590c';
        ctx.fillRect(0, y + 1, 4, rh - 2);
      }
      if (!sharp || rh >= 11) {
        ctx.fillStyle = hovered || pressed ? '#000' : sharp ? '#b0b0c0' : '#22222e';
        ctx.fillText(midiToName(midi), KEY_W - 6, y + rh / 2);
      }
    }
  }

  // Dim the rows outside the note band (roll and keys).
  renderBand() {
    const { ctx, data: d } = this;
    const { lo, hi } = this.display;
    const top = this.noteToY(Math.min(d.noteCount - 1, hi - d.midiMin)); // y of highest in-band row
    const bottom = this.noteToY(Math.max(0, lo - d.midiMin)) + this.rowH();
    const rollBottom = RULER_H + this.rollH;
    ctx.fillStyle = 'rgba(8, 8, 14, 0.72)';
    if (top > RULER_H) ctx.fillRect(0, RULER_H, this.width, top - RULER_H);
    if (bottom < rollBottom) ctx.fillRect(0, bottom, this.width, rollBottom - bottom);
    if (top > RULER_H || bottom < rollBottom) {
      ctx.strokeStyle = 'rgba(110, 231, 255, 0.5)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (top > RULER_H) { ctx.moveTo(0, Math.round(top) + 0.5); ctx.lineTo(this.width, Math.round(top) + 0.5); }
      if (bottom < rollBottom) { ctx.moveTo(0, Math.round(bottom) - 0.5); ctx.lineTo(this.width, Math.round(bottom) - 0.5); }
      ctx.stroke();
    }
  }

  renderRuler() {
    const { ctx, data: d } = this;
    ctx.fillStyle = '#16161f';
    ctx.fillRect(KEY_W, 0, this.width - KEY_W, RULER_H);
    const secPerPx = this.framesPerPx * d.frameDuration;
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
    const step = steps.find((s) => s / secPerPx >= 70) ?? 300;
    const t0 = this.viewStart * d.frameDuration;
    const t1 = t0 + this.visibleFrames * d.frameDuration;
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
      const x = Math.round(this.frameToX(t / d.frameDuration)) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath();
      ctx.moveTo(x, RULER_H - 6);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();
      ctx.fillStyle = '#a0a0b8';
      ctx.fillText(formatTime(this.timeLabel(t)), x + 3, RULER_H / 2);
    }
  }

  renderMarkers() {
    const { ctx, data: d } = this;
    const bottom = RULER_H + this.rollH;

    if (this.cursor != null) {
      const x0 = this.frameToX(this.cursor - 0.5);
      const x1 = this.frameToX(this.cursor + 0.5);
      if (x1 >= KEY_W && x0 <= this.width) {
        ctx.fillStyle = 'rgba(255, 214, 10, 0.18)';
        ctx.fillRect(Math.max(KEY_W, x0), RULER_H, Math.max(2, x1 - x0), this.rollH);
        ctx.strokeStyle = '#ffd60a';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        const xc = Math.round((x0 + x1) / 2) + 0.5;
        ctx.moveTo(xc, RULER_H);
        ctx.lineTo(xc, bottom);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (this.playhead != null) {
      const x = Math.round(this.frameToX(this.playhead / d.frameDuration)) + 0.5;
      if (x >= KEY_W && x <= this.width) {
        ctx.strokeStyle = '#ff4d6d';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, bottom);
        ctx.stroke();
        ctx.lineWidth = 1;
      }
    }

    if (this.hover?.frame != null && this.hover.note >= 0 && this.hover.note < d.noteCount) {
      const { frame, note } = this.hover;
      const label = `${midiToName(d.midiMin + note)}  ${formatTime(this.timeLabel(frame * d.frameDuration))}`;
      ctx.font = '12px system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 12;
      let x = this.frameToX(frame) + 12;
      if (x + tw > this.width) x -= tw + 24;
      const y = Math.max(RULER_H + 2, this.noteToY(note) - 22);
      ctx.fillStyle = 'rgba(0,0,0,0.75)';
      ctx.fillRect(x, y, tw, 20);
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + 6, y + 10);
    }
  }

  renderOverview() {
    const { ctx, data: d } = this;
    const y = this.height - OVERVIEW_H;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.overview, KEY_W, y, this.rollW, OVERVIEW_H);
    ctx.fillStyle = '#16161f';
    ctx.fillRect(0, y, KEY_W - 2, OVERVIEW_H);
    ctx.fillStyle = '#8a8aa0';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('overview', (KEY_W - 2) / 2, y + OVERVIEW_H / 2);

    const scale = this.rollW / d.frameCount;
    const vx = KEY_W + this.viewStart * scale;
    const vw = Math.max(3, this.visibleFrames * scale);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(vx, y, vw, OVERVIEW_H);
    ctx.strokeStyle = '#fff';
    ctx.strokeRect(vx + 0.5, y + 0.5, vw - 1, OVERVIEW_H - 1);

    if (this.playhead != null) {
      const px = KEY_W + (this.playhead / d.frameDuration) * scale;
      ctx.fillStyle = '#ff4d6d';
      ctx.fillRect(px - 1, y, 2, OVERVIEW_H);
    }
  }

  // --- interaction -------------------------------------------------------

  bindEvents() {
    const c = this.canvas;
    let drag = null;

    const pos = (e) => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const inOverview = (y) => y >= this.height - OVERVIEW_H;
    const inRows = (y) => y > RULER_H && y < RULER_H + this.rollH;
    const onKeys = (p) => p.x < KEY_W && inRows(p.y);
    const centerOnOverview = (x) => {
      const scale = this.rollW / this.data.frameCount;
      this.viewStart = (x - KEY_W) / scale - this.visibleFrames / 2;
      this.clampView();
      this.draw();
    };

    c.addEventListener('wheel', (e) => {
      if (!this.data) return;
      e.preventDefault();
      const { x } = pos(e);
      if (e.ctrlKey || e.metaKey) {
        this.zoomAt(Math.max(KEY_W, x), Math.exp(e.deltaY * 0.002));
      } else {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        this.viewStart += delta * this.framesPerPx;
        this.clampView();
        this.draw();
      }
    }, { passive: false });

    c.addEventListener('pointerdown', (e) => {
      if (!this.data) return;
      const p = pos(e);
      if (onKeys(p)) {
        const n = this.yToNote(p.y);
        if (n < 0 || n >= this.data.noteCount) return;
        this.pressed = n;
        clearTimeout(this.pressTimer);
        this.pressTimer = setTimeout(() => { this.pressed = null; this.draw(); }, 300);
        this.onKeyClick?.(this.data.midiMin + n);
        this.draw();
        return;
      }
      c.setPointerCapture(e.pointerId);
      if (inOverview(p.y)) {
        drag = { mode: 'overview' };
        centerOnOverview(p.x);
      } else {
        drag = { mode: 'roll', x: p.x, y: p.y, start: this.viewStart, moved: false };
      }
    });

    c.addEventListener('pointermove', (e) => {
      if (!this.data) return;
      const p = pos(e);
      if (drag?.mode === 'overview') {
        centerOnOverview(p.x);
        return;
      }
      if (drag?.mode === 'roll') {
        if (Math.abs(p.x - drag.x) > 4) drag.moved = true;
        if (drag.moved) {
          this.viewStart = drag.start - (p.x - drag.x) * this.framesPerPx;
          this.clampView();
        }
      }
      if (p.x > KEY_W && inRows(p.y)) {
        this.hover = { frame: Math.round(this.xToFrame(p.x)), note: this.yToNote(p.y) };
      } else if (!drag && onKeys(p)) {
        this.hover = { frame: null, note: this.yToNote(p.y) };
      } else {
        this.hover = null;
      }
      c.style.cursor = this.hover?.frame === null ? 'pointer' : '';
      this.draw();
    });

    c.addEventListener('pointerup', (e) => {
      if (drag?.mode === 'roll' && !drag.moved) {
        const p = pos(e);
        if (p.x > KEY_W) this.setCursor(this.xToFrame(p.x));
      }
      drag = null;
    });

    c.addEventListener('pointerleave', () => {
      this.hover = null;
      this.draw();
    });
  }
}
