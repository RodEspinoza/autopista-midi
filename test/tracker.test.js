import test from 'node:test';
import assert from 'node:assert/strict';
import { TrafficTracker, createMidiFile, slotToNotes, slotToChord, homography } from '../src/index.js';

const W = 400, H = 533, FPS = 30;
const road = [[0.4, 0.1], [0.7, 0.1], [0.85, 0.75], [0.25, 0.75]];
const crossing = [[0.23, 0.8], [0.87, 0.8], [0.9, 0.95], [0.2, 0.95]];

// Fondo con textura reproducible, para que el estabilizador tenga de dónde agarrarse.
const noise = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
const ground = (x, y) => 60 + 120 * noise(Math.floor(x / 9), Math.floor(y / 9));
const inQuad = (q, x, y) => q.every((p, i) => {
  const r = q[(i + 1) % 4];
  return (r[0] - p[0]) * (y - p[1]) - (r[1] - p[1]) * (x - p[0]) >= 0;
});

/** Dibuja la calle con objetos (cuadriláteros en 0..1) y la cámara corrida (dx, dy). */
function frame(shapes, dx = 0, dy = 0) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = x - dx, Y = y - dy, fx = X / W, fy = Y / H, k = (y * W + x) * 4;
    let c = inQuad(road, fx, fy) || inQuad(crossing, fx, fy) ? 100 : ground(X, Y), rgb = null;
    for (const s of shapes) if (inQuad(s, fx, fy)) { c = 230; rgb = s.rgb; }
    data[k] = rgb?.[0] ?? c; data[k + 1] = rgb?.[1] ?? c; data[k + 2] = rgb?.[2] ?? c;
    data[k + 3] = 255;
  }
  return { data, width: W, height: H };
}
const box = (quad, u0, u1, v0, v1) => { const p = homography(quad); return [p(u0, v0), p(u1, v0), p(u1, v1), p(u0, v1)]; };
const car = (u, v, length = 0.1, width = 0.62) => box(road, (u - width / 2) / 3, (u + width / 2) / 3, v - length, v);

function run(shapesAt, seconds, { shake = () => [0, 0], ...options } = {}) {
  const tracker = new TrafficTracker({ width: W, height: H, road, crossing, ...options }), events = [];
  for (let i = 0; i < seconds * FPS; i++) events.push(...tracker.process(frame(shapesAt(i / FPS), ...shake(i)), i / FPS));
  return events;
}
const drive = (start, u, length, width) => t => {
  const v = (t - start) * 0.4;
  return v > 0 && v - (length ?? 0.1) < 1 ? [car(typeof u === 'function' ? u(v) : u, v, length, width)] : [];
};
const vehicles = events => events.filter(e => e.type === 'vehicle');

test('cada pista toca su nota, una sola vez', () => {
  const cars = [drive(1.5, 0.5), drive(3, 1.5), drive(4.5, 2.5)];
  const out = vehicles(run(t => cars.flatMap(c => c(t)), 7.5));
  assert.deepEqual(out.map(e => [e.slot, e.trigger, e.size]), [[0, 'line', 'normal'], [2, 'line', 'normal'], [4, 'line', 'normal']]);
});

test('un cambio de pista toca la nota intermedia', () => {
  const out = vehicles(run(drive(1.5, v => 0.5 + Math.min(1, Math.max(0, (v - 0.2) / 0.25))), 4.5));
  assert.deepEqual(out.map(e => [e.slot, e.trigger]), [[1, 'laneChange'], [2, 'line']]);
});

test('una moto entre pistas es small y toca la intermedia', () => {
  const [e, ...rest] = vehicles(run(drive(1.5, 1, 0.07, 0.3), 4.5));
  assert.equal(rest.length, 0);
  assert.deepEqual([e.slot, e.size], [1, 'small']);
});

test('un bus avisa cuando termina de pasar', () => {
  const out = run(drive(1.5, 1.5, 0.4), 6);
  assert.equal(vehicles(out)[0].size, 'large');
  const end = out.find(e => e.type === 'vehicleEnd');
  assert.ok(Math.abs(end.duration - 1) < 0.2, `duró ${end.duration}`);
});

test('un peatón pisa las zonas en orden y no suena como auto', () => {
  const walker = t => { const u = (t - 1.5) * 0.2; return u > 0 && u < 1 ? [box(crossing, u - 0.03, u + 0.03, 0.2, 0.9)] : []; };
  const out = run(walker, 7);
  const zones = out.filter(e => e.type === 'step').map(e => e.zone);
  assert.ok(zones.length >= 6, `zonas: ${zones}`);
  assert.deepEqual(zones, [...zones].sort((a, b) => a - b));
  assert.equal(vehicles(out).length, 0);
});

test('con la cámara temblando no inventa notas y encuentra el auto', () => {
  const shake = i => [Math.round(12 * Math.sin(i / 9) + 5 * Math.sin(i / 2.3)), Math.round(9 * Math.cos(i / 7) - 9)];
  assert.deepEqual(run(() => [], 4, { shake }), []);
  const out = run(drive(1.5, 1.5), 4.5, { shake });
  assert.deepEqual(vehicles(out).map(e => e.slot), [2]);
});

test('reconoce el color de cada vehículo', () => {
  const paints = { white: [235, 235, 230], gray: [140, 144, 148], black: [28, 29, 32], red: [190, 30, 35], yellow: [235, 180, 30], green: [35, 120, 65], blue: [40, 85, 170] };
  const cars = Object.values(paints).map((rgb, i) => { const d = drive(1.5 + i * 1.2, 0.5 + i % 3); return t => d(t).map(s => Object.assign(s, { rgb })); });
  const out = vehicles(run(t => cars.flatMap(c => c(t)), 12));
  assert.deepEqual(out.map(e => e.color), Object.keys(paints));
});

test('los acordes salen de la escala', () => {
  assert.deepEqual(slotToChord(0, 'white'), [60, 64, 67]);  // do mayor
  assert.deepEqual(slotToChord(2, 'white'), [62, 65, 69]);  // re menor
  assert.deepEqual(slotToChord(4, 'black'), [64, 67, 71, 74]); // mi menor 7
  assert.deepEqual(slotToChord(1, 'white'), [61, 65, 68]);  // de paso
  assert.deepEqual(slotToChord(5, 'white'), [65, 69, 72]);  // entre mi y fa: fa mayor
  assert.deepEqual(slotToChord(10, 'white', { scale: 'pentatonic' }), [72, 76, 79]);
  assert.deepEqual(slotToChord(0, 'desconocido'), [60, 64, 67]);
});

test('notas de cada slot', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(s => slotToNotes(s)), [[60], [61], [62], [63], [64]]);
  assert.deepEqual(slotToNotes(5), [64, 65]);
});

test('el archivo MIDI está bien formado', () => {
  const bytes = createMidiFile([{ note: 60, time: 1, duration: 0.5 }, { note: 36, time: 1.5, duration: 0.1, channel: 9 }], { bpm: 120, programs: { 0: 12 } });
  const text = (a, b) => String.fromCharCode(...bytes.slice(a, b));
  assert.equal(text(0, 4), 'MThd');
  assert.equal(text(14, 18), 'MTrk');
  assert.equal(new DataView(bytes.buffer).getUint32(18), bytes.length - 22);
  assert.deepEqual([...bytes.slice(-4)], [0, 0xff, 0x2f, 0]);
  assert.ok(createMidiFile([]).length > 22);
});

test('con tracks separa los instrumentos en formato 1', () => {
  const bytes = createMidiFile([
    { note: 60, time: 0, duration: 0.5 }, { note: 36, time: 3, duration: 0.1, channel: 9 },
  ], { bpm: 120, tracks: [{ name: 'Autos', channels: [0] }, { name: 'Buses', channels: [2] }, { name: 'Peatones', channels: [9] }] });
  const view = new DataView(bytes.buffer), found = [];
  assert.equal(view.getUint16(8), 1);
  assert.equal(view.getUint16(10), 3); // tempo, autos y peatones: la pista vacía se omite
  let at = 14;
  while (at < bytes.length) {
    const size = view.getUint32(at + 4), data = bytes.slice(at + 8, at + 8 + size);
    if (data[1] === 0xff && data[2] === 3) found.push(new TextDecoder().decode(data.slice(4, 4 + data[3])));
    at += 8 + size;
  }
  assert.equal(at, bytes.length);
  assert.deepEqual(found, ['Autos', 'Peatones']);
});

test('valida las opciones y el tamaño del cuadro', () => {
  assert.throws(() => new TrafficTracker({ width: W, height: H }), /road/);
  assert.throws(() => new TrafficTracker({ width: W, height: H, road }).process({ data: [], width: 1, height: 1 }, 0), RangeError);
});
