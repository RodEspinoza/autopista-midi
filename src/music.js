/** Grados de cada escala, en semitonos, para hasta seis pistas. */
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9],
  minor: [0, 2, 3, 5, 7, 8],
  pentatonic: [0, 2, 4, 7, 9, 12],
};

/**
 * Notas MIDI de un slot del TrafficTracker.
 * Par: la nota de la pista. Impar: la intermedia. Si entre dos pistas no hay
 * nota intermedia (mi y fa), devuelve las dos juntas.
 */
export function slotToNotes(slot, { root = 60, scale = 'major' } = {}) {
  const note = lane => root + SCALES[scale][lane], low = note(slot >> 1);
  if (slot % 2 === 0) return [low];
  const high = note((slot >> 1) + 1);
  return high - low > 1 ? [low + 1] : [low, high];
}

// Escalas completas para armar acordes; la pentatónica usa los de la mayor.
const FULL = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };

/**
 * Forma de acorde de cada color, en grados de la escala contados desde la nota de
 * la pista. Como salen de la misma escala, siempre combinan entre sí.
 */
export const COLOR_CHORDS = {
  white: [0, 2, 4],       // tríada
  gray: [0, 1, 4],        // sus2
  black: [0, 2, 4, 6],    // séptima
  red: [0, 3, 4],         // sus4
  yellow: [0, 2, 4, 5],   // sexta
  green: [0, 4, 7],       // quinta y octava
  blue: [0, 2, 4, 8],     // novena
};

/**
 * Notas del acorde de un vehículo: la pista da la fundamental y el color, la forma.
 * Entre dos pistas suena un acorde de paso: el de la pista izquierda un semitono arriba,
 * o el de la derecha si no hay nota intermedia.
 */
export function slotToChord(slot, color, { root = 60, scale = 'major', chords = COLOR_CHORDS } = {}) {
  const lanes = SCALES[scale], full = FULL[scale] ?? FULL.major, shape = chords[color] ?? chords.white ?? COLOR_CHORDS.white;
  let lane = slot >> 1, shift = 0;
  if (slot % 2) { if (lanes[lane + 1] - lanes[lane] > 1) shift = 1; else lane++; }
  const base = full.indexOf(lanes[lane] % 12), octave = lanes[lane] >= 12 ? 12 : 0;
  return shape.map(step => {
    const degree = base + step;
    return root + shift + octave + full[degree % 7] + 12 * Math.floor(degree / 7);
  });
}
