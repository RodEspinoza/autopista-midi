import { homography, applySimilarity } from './geometry.js';

const WARMUP = 30;        // cuadros antes de empezar a detectar
const FAST_LEARN = 50;    // cuadros en que el fondo se aprende rápido
const STILL_SECONDS = 45; // algo quieto este tiempo pasa a ser parte del fondo

/**
 * Detecta y sigue objetos en movimiento dentro de un cuadrilátero.
 *
 * Endereza la zona a una grilla vista desde arriba, aprende cómo se ve vacía,
 * agrupa las celdas que cambiaron y une esos grupos entre cuadros.
 *
 * Es detección de movimiento, no reconocimiento: no sabe si algo es un auto.
 */
export class RegionDetector {
  /**
   * @param {object} o
   * @param {number[][]} o.quad     zona en fracciones de la imagen
   * @param {number} o.width        ancho de análisis
   * @param {number} o.height       alto de análisis
   * @param {number} o.cols         columnas de la grilla
   * @param {number} o.rows         filas de la grilla
   * @param {number} o.unit         columnas que equivalen a 1 en la posición u de los objetos
   * @param {number} o.minArea      celdas mínimas de un objeto
   * @param {number} o.minWidth     ancho mínimo en celdas
   * @param {number} [o.maxWidth]   ancho máximo en celdas
   * @param {number} o.gateU        cuánto puede saltar un objeto en u entre cuadros
   * @param {number} o.gateV        cuánto puede saltar un objeto en v entre cuadros
   * @param {number} o.maxCover     fracción de la zona que puede cambiar antes de desconfiar del cuadro
   * @param {(cells: number) => number} [o.split]  en cuántos objetos dividir un grupo según su ancho
   * @param {boolean} [o.coast]     seguir por inercia a un objeto que se junta con otro
   * @param {(track, now: number, previousV: number) => void} o.onStep  se llama cada vez que un objeto avanza
   */
  constructor(o) {
    this.o = { maxWidth: Infinity, split: () => 1, coast: false, ...o };
    const { cols, rows, width, height } = o, size = cols * rows, project = homography(o.quad);
    this.size = size;
    this.position = new Float32Array(size * 2);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [x, y] = project((i + 0.5) / cols, (j + 0.5) / rows), k = (j * cols + i) * 2;
      this.position[k] = x * width;
      this.position[k + 1] = y * height;
    }
    this.background = new Float32Array(size * 3);
    this.current = new Float32Array(size * 3);
    this.visible = new Uint8Array(size);
    this.known = new Uint8Array(size);
    this.mask = new Uint8Array(size);
    this.label = new Uint8Array(size);
    this.frames = 0;
    this.coveredFrames = 0; // cuadros seguidos con casi toda la zona cambiada
    this.tracks = [];
    this.nextId = 1;
  }

  /**
   * @param {Uint8ClampedArray} rgba  cuadro de width × height
   * @param {number[]} motion         movimiento de cámara (Stabilizer.motion)
   * @param {number} now              tiempo en segundos
   * @param {number} threshold        diferencia de color mínima (0..255)
   */
  process(rgba, motion, now, threshold) {
    this.#sample(rgba, motion);
    this.frames++;
    if (this.#subtract(threshold) > this.o.maxCover) { this.coveredFrames++; return; }
    this.coveredFrames = 0;
    if (this.frames < WARMUP) return;
    this.#closeGaps();
    this.#track(this.#findBlobs(), now);
  }

  /** Lee el color de cada celda, con cuatro muestras interpoladas. */
  #sample(rgba, motion) {
    const { width: w, height: h } = this.o, { position, current: cur, visible, known, background: bg } = this, stride = w * 4;
    for (let k = 0; k < this.size; k++) {
      const [x, y] = applySimilarity(motion, position[k * 2], position[k * 2 + 1]);
      if (x < 2 || y < 2 || x > w - 4 || y > h - 4) { visible[k] = 0; continue; }
      visible[k] = 1;
      const at = k * 3;
      cur[at] = cur[at + 1] = cur[at + 2] = 0;
      for (let q = 0; q < 4; q++) {
        const X = x + (q & 1 ? 0.7 : -0.7), Y = y + (q & 2 ? 0.7 : -0.7);
        const ix = Math.floor(X), iy = Math.floor(Y), a = X - ix, b = Y - iy, p = (iy * w + ix) * 4;
        for (let c = 0; c < 3; c++) {
          cur[at + c] += 0.25 * ((rgba[p + c] * (1 - a) + rgba[p + 4 + c] * a) * (1 - b)
            + (rgba[p + stride + c] * (1 - a) + rgba[p + stride + 4 + c] * a) * b);
        }
      }
      if (!known[k]) { known[k] = 1; for (let c = 0; c < 3; c++) bg[at + c] = cur[at + c]; }
    }
  }

  /** Marca las celdas distintas al fondo y actualiza el fondo. Devuelve la fracción marcada. */
  #subtract(threshold) {
    const { cols, rows } = this.o, { background: bg, current: cur, visible, mask, size } = this;

    // cambio general de luz (nubes, exposición automática): se descuenta la mediana
    const sample = [];
    for (let k = 3; k < size; k += 11) if (visible[k]) sample.push(cur[k * 3 + 1] - bg[k * 3 + 1]);
    sample.sort((a, b) => a - b);
    const light = sample[sample.length >> 1] || 0;

    let changed = 0, total = 0;
    for (let k = 0; k < size; k++) {
      if (!visible[k]) { mask[k] = 0; continue; }
      const at = k * 3, r = cur[at] - light, g = cur[at + 1] - light, b = cur[at + 2] - light;
      const difference = q => Math.max(Math.abs(r - bg[q * 3]), Math.abs(g - bg[q * 3 + 1]), Math.abs(b - bg[q * 3 + 2]));
      let d = difference(k);
      if (d > threshold) {
        // si se parece a un vecino del fondo es temblor en un borde, no un objeto
        const i = k % cols, j = (k - i) / cols;
        for (let y = Math.max(0, j - 1); y <= Math.min(rows - 1, j + 1) && d > threshold; y++)
          for (let x = Math.max(0, i - 1); x <= Math.min(cols - 1, i + 1); x++) d = Math.min(d, difference(y * cols + x));
      }
      const on = d > threshold ? 1 : 0;
      mask[k] = on; changed += on; total++;
      const rate = this.frames < FAST_LEARN ? 0.09 : on ? 0.0004 : 0.04;
      for (let c = 0; c < 3; c++) bg[at + c] += (cur[at + c] - bg[at + c]) * rate;
    }
    return total ? changed / total : 0;
  }

  /** Une huecos cortos a lo largo del camino (parabrisas, sombras). */
  #closeGaps() {
    const { cols, rows } = this.o, { mask } = this;
    for (let i = 0; i < cols; i++) {
      let last = -9;
      for (let j = 0; j < rows; j++) if (mask[j * cols + i] === 1) {
        if (j - last > 1 && j - last < 5) for (let q = last + 1; q < j; q++) mask[q * cols + i] = 2;
        last = j;
      }
    }
  }

  #findBlobs() {
    const { cols, rows, unit, minArea, minWidth, maxWidth, split } = this.o, { mask, label, size } = this;
    label.fill(0);
    const blobs = [], stack = [];
    for (let start = 0; start < size; start++) {
      if (!mask[start] || label[start]) continue;
      const cells = [];
      label[start] = 1; stack.push(start);
      while (stack.length) {
        const q = stack.pop(), i = q % cols, j = (q - i) / cols;
        cells.push(q);
        for (let y = Math.max(0, j - 1); y <= Math.min(rows - 1, j + 1); y++) for (let x = Math.max(0, i - 1); x <= Math.min(cols - 1, i + 1); x++) {
          const r = y * cols + x;
          if (mask[r] && !label[r]) { label[r] = 1; stack.push(r); }
        }
      }
      if (cells.length < minArea) continue;
      let left = cols, right = 0;
      for (const q of cells) { left = Math.min(left, q % cols); right = Math.max(right, q % cols); }
      const parts = split(right - left + 1), span = (right - left + 1) / parts;
      for (let p = 0; p < parts; p++) {
        const own = parts === 1 ? cells : cells.filter(q => { const i = q % cols - left; return i >= p * span && i < (p + 1) * span; });
        if (own.length < minArea) continue;
        let a = cols, b = 0, top = rows, bottom = 0;
        for (const q of own) {
          const i = q % cols, j = (q - i) / cols;
          a = Math.min(a, i); b = Math.max(b, i); top = Math.min(top, j); bottom = Math.max(bottom, j);
        }
        const wide = b - a + 1;
        if (wide < minWidth || wide > maxWidth) continue;
        // la parte más cercana a la cámara toca el suelo: ahí se mide la posición
        const limit = bottom - Math.max(3, (bottom - top) * 0.4);
        let sum = 0, count = 0;
        for (const q of own) { const i = q % cols; if ((q - i) / cols >= limit) { sum += i + 0.5; count++; } }
        blobs.push({
          u: sum / count / unit, v: (bottom + 1) / rows,
          left: a / cols, right: (b + 1) / cols, top: top / rows,
          length: (bottom - top + 1) / rows, width: wide / unit, cells: own,
        });
      }
    }
    return blobs;
  }

  #track(blobs, now) {
    const { cols, unit, gateU, gateV, coast, onStep } = this.o, { tracks } = this;

    const pairs = [];
    tracks.forEach((t, ti) => {
      const v = t.v + t.speed * (now - t.time), gate = t.hits < 3 ? gateV * 1.5 : gateV;
      blobs.forEach((b, bi) => {
        const du = Math.abs(b.u - t.u), dv = Math.abs(b.v - v);
        if (du < gateU && dv < gate) pairs.push([du / gateU + dv / gateV * 0.8, ti, bi]);
      });
    });
    pairs.sort((a, b) => a[0] - b[0]);

    const usedTracks = new Set(), usedBlobs = new Set();
    for (const [, ti, bi] of pairs) {
      if (usedTracks.has(ti) || usedBlobs.has(bi)) continue;
      usedTracks.add(ti); usedBlobs.add(bi);
      const t = tracks[ti], b = blobs[bi], before = t.v, dt = Math.max(0.001, now - t.time);
      const dv = b.v - before, du = (b.u - t.u) * 0.55;
      // avance neto reciente frente a recorrido reciente: distingue avanzar de vibrar
      t.netV = t.netV * 0.93 + dv; t.pathV = t.pathV * 0.93 + Math.abs(dv);
      t.netU = t.netU * 0.95 + du; t.pathU = t.pathU * 0.95 + Math.abs(du);
      t.speed = t.speed * 0.7 + dv / dt * 0.3;
      t.u += du; t.v = b.v; t.time = t.seen = now; t.hits++; t.blob = b;
      if (Math.hypot((t.u - t.anchorU) / gateU, (t.v - t.anchorV) / gateV) > 0.35) { t.anchorU = t.u; t.anchorV = t.v; t.movedAt = now; }
      if (now - t.movedAt > STILL_SECONDS) {
        for (const q of b.cells) for (let c = 0; c < 3; c++) this.background[q * 3 + c] = this.current[q * 3 + c];
        t.seen = -Infinity;
        continue;
      }
      onStep(t, now, before);
    }

    // un objeto que se junta con otro sigue avanzando por inercia un momento
    if (coast) tracks.forEach((t, ti) => {
      if (usedTracks.has(ti) || t.crossed || t.hits < 6 || now - t.seen > 0.9) return;
      if (Math.abs(t.v - t.startV) < 0.1 || Math.abs(t.netV) < t.pathV * 0.5) return;
      const before = t.v, v = before + t.speed * (now - t.time), x = t.u * unit / cols;
      if (!blobs.some(b => x > b.left && x < b.right && v > b.top && v <= b.v + 0.03)) return;
      t.time = t.coastedAt = now;
      t.v = v;
      t.netV = t.netV * 0.93 + v - before; t.pathV = t.pathV * 0.93 + Math.abs(v - before);
      t.blob = { ...t.blob, v, top: t.blob.top + v - t.blob.v };
      onStep(t, now, before);
    });

    blobs.forEach((b, i) => {
      if (usedBlobs.has(i)) return;
      tracks.push({
        id: this.nextId++, u: b.u, v: b.v, startU: b.u, startV: b.v, anchorU: b.u, anchorV: b.v, movedAt: now,
        speed: 0, netU: 0, netV: 0, pathU: 0, pathV: 0, time: now, seen: now, hits: 1, blob: b,
        lane: null, width: 0, crossed: false,
      });
    });
    this.tracks = tracks.filter(t => now - t.seen < 0.3 || t.coastedAt === now);
  }
}
