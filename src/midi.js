const TICKS = 480; // por negra
const BAR = TICKS * 4;

const text = s => [...new TextEncoder().encode(s)];
const uint32 = x => [x >>> 24 & 255, x >> 16 & 255, x >> 8 & 255, x & 255];
const variable = x => { const out = [x & 127]; while (x >>= 7) out.unshift(x & 127 | 128); return out; };
const chunk = (id, bytes) => [...text(id), ...uint32(bytes.length), ...bytes];
const name = s => { const b = text(s); return [0, 0xff, 0x03, ...variable(b.length), ...b]; };

/** Une varias listas de mensajes [tick, orden, bytes] en el cuerpo de una pista. */
function body(messages, end) {
  const out = [];
  let at = 0;
  for (const [tick, , bytes] of [...messages].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    out.push(...variable(tick - at), ...bytes);
    at = tick;
  }
  out.push(...variable(Math.max(0, end - at)), 0xff, 0x2f, 0);
  return out;
}

/**
 * Crea un archivo MIDI estándar.
 *
 * Sin `tracks` sale en formato 0: todo en una pista. Con `tracks` sale en formato 1,
 * una pista con nombre por instrumento, que es lo que Ableton Live necesita para
 * separarlas. Todas parten en el mismo punto y terminan en el mismo compás de 4/4.
 *
 * @param {{note: number, time: number, duration: number, velocity?: number, channel?: number}[]} notes  tiempos en segundos
 * @param {object} [options]
 * @param {number} [options.bpm=120]
 * @param {boolean} [options.quantize=false]  ajustar a semicorcheas
 * @param {Record<number, number>} [options.programs]  instrumento General MIDI por canal
 * @param {{name: string, channels: number[]}[]} [options.tracks]  pistas; las que quedan vacías se omiten
 * @returns {Uint8Array}
 */
export function createMidiFile(notes, { bpm = 120, quantize = false, programs = {}, tracks } = {}) {
  const perSecond = TICKS * bpm / 60, grid = TICKS / 4;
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

  const messages = channels => [
    ...Object.entries(programs).filter(([c]) => !channels || channels.includes(+c)).map(([c, p]) => [0, -1, [0xc0 | +c, p]]),
    ...played.filter(p => !channels || channels.includes(p.channel)).flatMap(p => [
      [p.on, 1, [0x90 | p.channel, p.note, p.velocity]],
      [p.off, 0, [0x80 | p.channel, p.note, 0]],
    ]),
  ];
  const lastTick = Math.max(0, ...played.map(p => p.off));
  const tempo = Math.round(6e7 / bpm);
  const setup = [0, 0xff, 0x51, 3, tempo >> 16 & 255, tempo >> 8 & 255, tempo & 255, 0, 0xff, 0x58, 4, 4, 2, 24, 8];

  let chunks;
  if (tracks) {
    const end = Math.max(1, Math.ceil(lastTick / BAR)) * BAR;
    const used = tracks.filter(t => played.some(p => t.channels.includes(p.channel)));
    chunks = [[...setup, ...body([], 0)], ...used.map(t => [...name(t.name), ...body(messages(t.channels), end)])];
  } else {
    chunks = [[...setup, ...body(messages(), lastTick)]];
  }
  const header = [0, tracks ? 1 : 0, chunks.length >> 8, chunks.length & 255, TICKS >> 8, TICKS & 255];
  return Uint8Array.from([...chunk('MThd', header), ...chunks.flatMap(c => chunk('MTrk', c))]);
}
