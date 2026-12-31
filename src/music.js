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
