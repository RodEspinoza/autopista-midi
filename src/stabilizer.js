import { applySimilarity, IDENTITY } from './geometry.js';

const CELL = 5;          // tamaño del bloque de la imagen reducida
const PATCH = 5;         // radio de cada parche que se busca
const SEARCH = 6;        // radio de búsqueda alrededor de la predicción
const MIN_POINTS = 6;

/**
 * Sigue el fondo de la imagen (árboles, veredas, edificios) para saber cuánto se
 * movió la cámara respecto del primer cuadro. Estima una semejanza: traslación,
 * giro y escala.
 *
 * Siempre compara contra el cuadro de referencia, así que el error no se acumula.
 */
export class Stabilizer {
  /**
   * @param {number} width   ancho de análisis en píxeles
   * @param {number} height  alto de análisis en píxeles
   * @param {number[][][]} avoid  cuadriláteros con movimiento propio (0..1), donde no conviene anclarse
   */
  constructor(width, height, avoid = []) {
    this.width = width;
    this.height = height;
    this.avoid = avoid.map(q => q.map(([x, y]) => [x * width, y * height]));
    this.motion = [...IDENTITY];
    this.lostFrames = 0;
    this.points = null;
    this.velocity = [0, 0];
    this.cw = Math.floor(width / CELL);
    this.ch = Math.floor(height / CELL);
  }

  /** Procesa un cuadro en grises. Devuelve false si no pudo ubicarse. */
  update(gray) {
    if (!this.points) { this.#start(gray); return true; }
    if (this.points.length < MIN_POINTS) return true; // escena sin textura: se asume cámara fija

    const { width: w, height: h, motion: m, velocity: vel } = this;
    const small = this.#shrink(gray);
    const mid = applySimilarity(m, w / 2, h / 2);

    const fromShift = ([dx, dy]) => {
      const guess = [...m], c = applySimilarity(m, w / 2, h / 2);
      guess[2] += w / 2 + dx * CELL - c[0];
      guess[3] += h / 2 + dy * CELL - c[1];
      return this.#fit(gray, guess);
    };

    // 1) predicción por inercia  2) búsqueda gruesa cercana  3) búsqueda gruesa amplia
    let found = this.#fit(gray, [m[0], m[1], m[2] + vel[0], m[3] + vel[1]]);
    if (!found) {
      const cx = Math.round((mid[0] - w / 2 + vel[0]) / CELL);
      const cy = Math.round((mid[1] - h / 2 + vel[1]) / CELL);
      found = fromShift(this.#coarseShift(small, cx, cy, 4, 1));
    }
    if (!found && this.lostFrames % 4 === 0) {
      const [cx, cy] = this.#coarseShift(small, 0, 0, 24, 2);
      found = fromShift(this.#coarseShift(small, cx, cy, 2, 1));
    }
    if (!found) {
      this.lostFrames++;
      this.velocity = [0, 0];
      return false;
    }
    const now = applySimilarity(found, w / 2, h / 2);
    this.velocity = this.lostFrames ? [0, 0] : [now[0] - mid[0], now[1] - mid[1]];
    this.lostFrames = 0;
    this.motion = found;
    return true;
  }

  #start(gray) {
    this.ref = gray.slice();
    this.refSmall = this.#shrink(gray);
    this.points = [];
    this.#pickCorners(false);
    if (this.points.length < 14) this.#pickCorners(true);
  }

  #shrink(gray) {
    const { cw, ch, width } = this, out = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      let sum = 0;
      for (let b = 0; b < CELL; b++) for (let a = 0; a < CELL; a++) sum += gray[(y * CELL + b) * width + x * CELL + a];
      out[y * cw + x] = sum / (CELL * CELL);
    }
    return out;
  }

  /** La mejor esquina (Shi-Tomasi) de cada casilla de una grilla, para repartir los puntos. */
  #pickCorners(insideAvoid) {
    const { width: w, height: h, ref } = this;
    const inside = (x, y) => this.avoid.some(q => q.every((p, i) => {
      const r = q[(i + 1) % 4];
      return (r[0] - p[0]) * (y - p[1]) - (r[1] - p[1]) * (x - p[0]) > -300;
    }));
    const cols = 9, rows = Math.max(6, Math.round(9 * h / w));
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      let best = 250, point = null;
      for (let y = Math.max(9, Math.floor(j * h / rows)); y < Math.min(h - 9, (j + 1) * h / rows); y += 3) {
        for (let x = Math.max(9, Math.floor(i * w / cols)); x < Math.min(w - 9, (i + 1) * w / cols); x += 3) {
          if (inside(x, y) !== insideAvoid) continue;
          let a = 0, b = 0, c = 0;
          for (let v = -3; v < 4; v++) for (let u = -3; u < 4; u++) {
            const k = (y + v) * w + x + u, dx = ref[k + 1] - ref[k - 1], dy = ref[k + w] - ref[k - w];
            a += dx * dx; b += dx * dy; c += dy * dy;
          }
          const score = (a + c - Math.sqrt((a - c) ** 2 + 4 * b * b)) / 98;
          if (score > best) { best = score; point = [x, y]; }
        }
      }
      if (point) this.points.push(point);
    }
  }

  #coarseShift(small, cx, cy, radius, step) {
    const { cw, ch, refSmall } = this;
    let best = Infinity, out = [cx, cy];
    for (let dy = cy - radius; dy <= cy + radius; dy += step) for (let dx = cx - radius; dx <= cx + radius; dx += step) {
      const x0 = Math.max(0, -dx), x1 = Math.min(cw, cw - dx), y0 = Math.max(0, -dy), y1 = Math.min(ch, ch - dy);
      if (x1 <= x0 || y1 <= y0 || (x1 - x0) * (y1 - y0) < cw * ch * 0.4) continue;
      let sum = 0, mean = 0, count = 0;
      for (let y = y0; y < y1; y += 2) for (let x = x0 + (y >> 1 & 1); x < x1; x += 2) {
        const e = small[(y + dy) * cw + x + dx] - refSmall[y * cw + x];
        mean += e; sum += Math.min(e * e, 900); count++;
      }
      mean /= count;
      const cost = sum / count - Math.min(mean * mean, 100);
      if (cost < best) { best = cost; out = [dx, dy]; }
    }
    return out;
  }

  /** Busca cada punto cerca de donde debería estar y ajusta una semejanza con RANSAC. */
  #fit(gray, guess) {
    const { width: w, height: h, ref } = this;
    const matches = [], margin = PATCH + SEARCH + 1, side = 2 * SEARCH + 1, area = (2 * PATCH + 1) ** 2;
    const parabola = (a, b, c) => { const q = a + c - 2 * b; return q > 0 ? (a - c) / (2 * q) : 0; };

    for (const [x, y] of this.points) {
      const [px, py] = applySimilarity(guess, x, y), X = Math.round(px), Y = Math.round(py);
      if (X < margin || Y < margin || X >= w - margin || Y >= h - margin) continue;
      const cost = [];
      let best = Infinity, at = 0;
      for (let dy = -SEARCH; dy <= SEARCH; dy++) for (let dx = -SEARCH; dx <= SEARCH; dx++) {
        let sum = 0, mean = 0;
        for (let v = -PATCH; v <= PATCH; v++) {
          const a = (y + v) * w + x, b = (Y + dy + v) * w + X + dx;
          for (let u = -PATCH; u <= PATCH; u++) { const e = gray[b + u] - ref[a + u]; sum += e * e; mean += e; }
        }
        sum -= mean * mean / area; // ignora cambios de brillo
        if (sum < best) { best = sum; at = cost.length; }
        cost.push(sum);
      }
      const ix = at % side, iy = Math.floor(at / side);
      if (ix === 0 || iy === 0 || ix === side - 1 || iy === side - 1 || best / area > 900) continue;
      matches.push([x, y,
        X + ix - SEARCH + parabola(cost[at - 1], best, cost[at + 1]),
        Y + iy - SEARCH + parabola(cost[at - side], best, cost[at + side])]);
    }
    if (matches.length < MIN_POINTS) return null;

    const inliers = m => matches.filter(([x, y, X, Y]) => {
      const q = applySimilarity(m, x, y);
      return Math.hypot(q[0] - X, q[1] - Y) < 1.6;
    });
    let top = [];
    for (let i = 0; i < 90; i++) {
      const p = matches[Math.floor(Math.random() * matches.length)], q = matches[Math.floor(Math.random() * matches.length)];
      const x = q[0] - p[0], y = q[1] - p[1];
      if (Math.hypot(x, y) < 60) continue;
      const X = q[2] - p[2], Y = q[3] - p[3], d = x * x + y * y, a = (x * X + y * Y) / d, b = (x * Y - y * X) / d;
      if (Math.abs(Math.hypot(a, b) - 1) > 0.35) continue;
      const set = inliers([a, b, p[2] - a * p[0] + b * p[1], p[3] - b * p[0] - a * p[1]]);
      if (set.length > top.length) top = set;
    }
    if (top.length < MIN_POINTS || top.length < matches.length * 0.35) return null;

    let model;
    for (let round = 0; round < 2; round++) {
      model = leastSquares(top);
      top = inliers(model);
      if (top.length < MIN_POINTS) return null;
    }
    return model;
  }
}

function leastSquares(matches) {
  const k = matches.length;
  let x = 0, y = 0, X = 0, Y = 0, a = 0, b = 0, d = 0;
  for (const p of matches) { x += p[0] / k; y += p[1] / k; X += p[2] / k; Y += p[3] / k; }
  for (const p of matches) {
    const u = p[0] - x, v = p[1] - y, U = p[2] - X, V = p[3] - Y;
    a += u * U + v * V; b += u * V - v * U; d += u * u + v * v;
  }
  a /= d; b /= d;
  return [a, b, X - a * x + b * y, Y - b * x - a * y];
}
