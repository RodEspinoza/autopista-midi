import { homography, applySimilarity, IDENTITY } from './geometry.js';
import { Stabilizer } from './stabilizer.js';
import { RegionDetector } from './detector.js';
import { groundColor, voteColor, newVotes, decideColor } from './color.js';

const LANE_CELLS = 14;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/**
 * Convierte cuadros de una calle en eventos musicales. No toca el DOM ni el audio,
 * así que funciona en la página, en un Web Worker o en Node.
 *
 * Eventos que devuelve process():
 *   { type: 'vehicle', slot, trigger, size, color, velocity, trackId, time }
 *       slot: par = pista (0, 2, 4…), impar = entre dos pistas (1, 3…)
 *       trigger: 'line' al pasar la línea, 'laneChange' al cambiarse de pista
 *       size: 'small' (moto), 'normal', 'large' (bus o camión)
 *       color: 'white', 'gray', 'black', 'red', 'yellow', 'green' o 'blue' (aproximado)
 *   { type: 'vehicleEnd', slot, trackId, duration, time }
 *       un vehículo 'large' terminó de pasar la línea
 *   { type: 'step', zone, trackId, time }
 *       un peatón entró a otra zona del paso
 *   { type: 'lost' } / { type: 'found' }
 *       el estabilizador perdió o recuperó la escena
 *   { type: 'reset' }
 *       la imagen cambió por completo y se volvió a aprender el fondo
 */
export class TrafficTracker {
  /**
   * @param {object} o
   * @param {number} o.width            ancho de los cuadros (recomendado: 400)
   * @param {number} o.height           alto de los cuadros
   * @param {number[][]} o.road         esquinas del camino: lejos-izq, lejos-der, cerca-der, cerca-izq (0..1)
   * @param {number[][]} [o.crossing]   esquinas del paso peatonal; sin él no hay eventos 'step'
   * @param {number} [o.lanes=3]        cantidad de pistas
   * @param {number} [o.line=0.62]      línea que dispara la nota: 0 lejos, 1 cerca
   * @param {number} [o.zones=8]        zonas del paso peatonal
   * @param {number} [o.sensitivity=6]  1 a 10
   * @param {boolean} [o.stabilize=true] compensar el movimiento de la cámara
   */
  constructor(o) {
    this.options = { lanes: 3, line: 0.62, zones: 8, sensitivity: 6, stabilize: true, crossing: null, ...o };
    if (!(this.options.width > 0 && this.options.height > 0)) throw new TypeError('Faltan width y height');
    if (this.options.road?.length !== 4) throw new TypeError('road necesita cuatro esquinas');
    this.lengths = [];
    this.#build();
  }

  #build() {
    const { width, height, road, crossing, lanes, stabilize } = this.options;
    this.motion = [...IDENTITY];
    this.lost = false;
    this.long = [];
    this.stabilizer = stabilize ? new Stabilizer(width, height, crossing ? [road, crossing] : [road]) : null;
    this.gray = stabilize ? new Float32Array(width * height) : null;
    this.vehicles = new RegionDetector({
      quad: road, width, height, cols: lanes * LANE_CELLS, rows: 80, unit: LANE_CELLS,
      minArea: LANE_CELLS, minWidth: 2, gateU: 0.65, gateV: 0.12, maxCover: 0.7, coast: true,
      split: cells => Math.max(1, Math.round(cells / LANE_CELLS - 0.3)),
      onStep: (t, now, before) => this.#vehicle(t, now, before),
    });
    this.walkers = crossing && new RegionDetector({
      quad: crossing, width, height, cols: 96, rows: 24, unit: 96,
      minArea: 11, minWidth: 2, maxWidth: 19, gateU: 0.07, gateV: 0.35, maxCover: 0.8,
      onStep: (t, now) => this.#walker(t, now),
    });
  }

  /**
   * Procesa un cuadro.
   * @param {{data: Uint8ClampedArray, width: number, height: number}} image  ImageData o equivalente
   * @param {number} time  segundos, siempre creciente
   * @returns {object[]} eventos ocurridos en este cuadro
   */
  process(image, time) {
    const { width, height, sensitivity } = this.options, { data } = image;
    if (image.width !== width || image.height !== height) throw new RangeError(`Se esperaba un cuadro de ${width}×${height}`);
    this.events = [];

    if (this.stabilizer) {
      for (let i = 0, k = 0; i < this.gray.length; i++, k += 4) this.gray[i] = data[k] * 0.3 + data[k + 1] * 0.59 + data[k + 2] * 0.11;
      const ok = this.stabilizer.update(this.gray);
      this.motion = this.stabilizer.motion;
      if (!ok) {
        if (this.stabilizer.lostFrames === 12) { this.lost = true; this.events.push({ type: 'lost', time }); }
        this.#endLong(time);
        return this.events;
      }
      if (this.lost) { this.lost = false; this.events.push({ type: 'found', time }); }
    }

    const threshold = 62 - sensitivity * 4.4;
    this.walkers?.process(data, this.motion, time, threshold);
    this.ground = null; // se calcula solo si hay vehículos en el cuadro
    this.vehicles.process(data, this.motion, time, threshold);
    if (this.vehicles.coveredFrames > 8) {
      this.#endLong(time, true);
      this.#build();
      this.events.push({ type: 'reset', time });
      return this.events;
    }
    this.#endLong(time);
    return this.events;
  }

  /** Olvida los objetos en curso y conserva el fondo. Útil cuando un video vuelve al inicio. */
  clearTracks() {
    this.vehicles.tracks = [];
    if (this.walkers) this.walkers.tracks = [];
  }

  /** Lleva un punto del camino (u, v) a fracciones del cuadro actual, con el movimiento de cámara incluido. */
  project(u, v, region = 'road') {
    const { width, height } = this.options, [x, y] = homography(this.options[region])(u, v);
    const p = applySimilarity(this.motion, x * width, y * height);
    return [p[0] / width, p[1] / height];
  }

  #vehicle(t, now, before) {
    const { lanes, line } = this.options;
    t.width = Math.max(t.width, t.blob.width);
    if (t.seen === now) { // no votar cuando avanza por inercia: esas celdas ya son de otro
      this.ground ??= groundColor(this.vehicles.background, this.vehicles.visible);
      voteColor(t.votes ??= newVotes(), t.blob.cells, this.vehicles.current, this.ground);
    }
    if (!t.crossed && (before - line) * (t.v - line) <= 0 && before !== t.v) t.pendingAt = now;
    // solo cuenta lo que avanza de verdad
    if (t.hits < 6 || Math.abs(t.v - t.startV) < 0.1 || Math.abs(t.netV) < t.pathV * 0.5) return;

    const lane = clamp(Math.floor(t.u), 0, lanes - 1);
    if (t.lane == null) t.lane = lane;
    const emit = (slot, trigger) => {
      const size = t.large ? 'large' : t.width < 0.5 ? 'small' : 'normal';
      this.events.push({
        type: 'vehicle', slot, trigger, size, color: decideColor(t.votes), trackId: t.id, time: now,
        velocity: Math.round(clamp(70 + Math.abs(t.speed) * 70, 60, 120)),
      });
      if (size === 'large' && trigger === 'line') this.long.push({ track: t, slot, start: now, covered: now });
    };

    if (!t.crossed && t.pendingAt != null && now - t.pendingAt < 0.8) {
      t.crossed = true;
      t.large = t.width >= 0.5 && this.#isLong(t.blob.length);
      const edge = Math.round(t.u);
      if (edge > 0 && edge < lanes && Math.abs(t.u - edge) < 0.2) {
        if (t.edge !== edge) { t.edge = edge; emit(edge * 2 - 1, 'line'); }
      } else emit(lane * 2, 'line');
    }

    // el margen de 0,12 evita que un auto sobre la línea divisoria suene varias veces
    const next = t.u > t.lane + 1.12 ? t.lane + 1 : t.u < t.lane - 0.12 ? t.lane - 1 : t.lane;
    if (next !== t.lane && next >= 0 && next < lanes) {
      const edge = Math.max(next, t.lane);
      t.lane = next;
      if (t.edge !== edge) emit(edge * 2 - 1, 'laneChange');
      t.edge = null;
    }
  }

  /** Compara con el largo típico de los últimos vehículos. */
  #isLong(length) {
    this.lengths.push(length);
    if (this.lengths.length > 30) this.lengths.shift();
    if (this.lengths.length < 5) return length > 0.26;
    const sorted = [...this.lengths].sort((a, b) => a - b);
    return length > sorted[sorted.length >> 1] * 1.5;
  }

  #endLong(now, all = false) {
    const { line } = this.options;
    this.long = this.long.filter(x => {
      const t = x.track;
      if (this.vehicles.tracks.includes(t) && now - t.seen < 0.5 && t.blob.top < line && t.v >= line - 0.02) x.covered = now;
      if (!all && now - x.covered < 0.15) return true;
      this.events.push({ type: 'vehicleEnd', slot: x.slot, trackId: t.id, duration: x.covered - x.start, time: now });
      return false;
    });
  }

  #walker(t, now) {
    const { zones } = this.options, moved = Math.abs(t.u - t.startU);
    if (t.hits < 6 || moved < 0.05 || moved < Math.abs(t.v - t.startV) * 0.25 || Math.abs(t.netU) < t.pathU * 0.35) return;
    const x = t.u * zones;
    if (t.lane == null) t.lane = Math.floor(t.startU * zones);
    if (x > t.lane + 1.12 || x < t.lane - 0.12) {
      t.lane = clamp(Math.floor(x), 0, zones - 1);
      this.events.push({ type: 'step', zone: t.lane, trackId: t.id, time: now });
    }
  }
}
