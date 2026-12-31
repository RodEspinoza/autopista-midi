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

/**
 * Crea un archivo MIDI estándar (formato 0).
 * @param {{note: number, time: number, duration: number, velocity?: number, channel?: number}[]} notes  tiempos en segundos
 * @param {{bpm?: number, quantize?: boolean, programs?: Record<number, number>}} [options]
 *        quantize ajusta a semicorcheas; programs asigna un instrumento General MIDI por canal
 * @returns {Uint8Array}
 */
export function createMidiFile(notes, { bpm = 120, quantize = false, programs = {} } = {}) {
  const TICKS = 480, perSecond = TICKS * bpm / 60, grid = TICKS / 4;
  const start = notes.length ? Math.min(...notes.map(n => n.time)) : 0;
  const played = [], last = new Map();
  for (const n of [...notes].sort((a, b) => a.time - b.time)) {
    const ticks = (n.time - start) * perSecond, channel = n.channel ?? 0, key = channel * 128 + n.note, before = last.get(key);
    const on = quantize ? Math.round(ticks / grid) * grid : Math.round(ticks);
    if (before) {
      if (before.on === on) continue;          // la misma nota dos veces en el mismo instante
      before.off = Math.min(before.off, on);   // cortar la anterior si se pisan
    }
    const item = { channel, note: n.note, velocity: n.velocity ?? 95, on, off: on + Math.max(1, Math.round(n.duration * perSecond)) };
    last.set(key, item);
    played.push(item);
  }

  const messages = played.flatMap(p => [
    [p.on, 1, [0x90 | p.channel, p.note, p.velocity]],
    [p.off, 0, [0x80 | p.channel, p.note, 0]],
  ]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const variable = x => { const out = [x & 127]; while (x >>= 7) out.unshift(x & 127 | 128); return out; };
  const uint32 = x => [x >>> 24 & 255, x >> 16 & 255, x >> 8 & 255, x & 255];
  const tempo = Math.round(6e7 / bpm);
  const track = [0, 0xff, 0x51, 3, tempo >> 16 & 255, tempo >> 8 & 255, tempo & 255];
  for (const [channel, program] of Object.entries(programs)) track.push(0, 0xc0 | +channel, program);
  let at = 0;
  for (const [tick, , bytes] of messages) { track.push(...variable(tick - at), ...bytes); at = tick; }
  track.push(0, 0xff, 0x2f, 0);
  return new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, TICKS >> 8, TICKS & 255, 0x4d, 0x54, 0x72, 0x6b, ...uint32(track.length), ...track]);
}
