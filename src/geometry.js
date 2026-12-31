/**
 * Geometría: pasar del camino visto en perspectiva a un plano visto desde arriba.
 *
 * Un cuadrilátero son cuatro esquinas [x, y] en fracciones de la imagen (0..1),
 * en este orden: lejos-izquierda, lejos-derecha, cerca-derecha, cerca-izquierda.
 */

/** Devuelve f(u, v) -> [x, y]. u va de izquierda a derecha, v de lejos (0) a cerca (1). */
export function homography([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const a1 = x1 - x2, a2 = x3 - x2, a3 = x0 - x1 + x2 - x3;
  const b1 = y1 - y2, b2 = y3 - y2, b3 = y0 - y1 + y2 - y3;
  const det = a1 * b2 - a2 * b1;
  const g = (a3 * b2 - a2 * b3) / det;
  const h = (a1 * b3 - a3 * b1) / det;
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3;
  const d = y1 - y0 + g * y1, e = y3 - y0 + h * y3;
  return (u, v) => {
    const w = g * u + h * v + 1;
    return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w];
  };
}

export const IDENTITY = [1, 0, 0, 0];

/** Aplica una semejanza [a, b, c, d]: x' = a·x - b·y + c, y' = b·x + a·y + d. */
export const applySimilarity = (m, x, y) => [
  m[0] * x - m[1] * y + m[2],
  m[1] * x + m[0] * y + m[3],
];

/** true si el cuadrilátero es convexo, no degenerado y está en el orden esperado. */
export function isValidQuad(q, min = 0.002) {
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < min) return false;
  }
  return true;
}
