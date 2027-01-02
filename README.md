# Autopista MIDI

Convierte el tráfico de una calle en música. Cada pista es una nota, un cambio de pista toca la nota intermedia y los peatones que cruzan son la percusión.

*Turns street traffic into music. Lanes are notes, lane changes play the note in between, and pedestrians are the drums. The tracking code in `src/` has no dependencies and runs in browsers, Web Workers and Node.*

<img src="docs/captura.png" width="320" alt="La página con la calle simulada, el piano de tres pistas y los pads de los peatones">

Este repositorio tiene dos partes:

- **La librería** (`src/`): sigue autos y peatones en video y entrega eventos. No usa el DOM, ni audio, ni dependencias.
- **La página** (`index.html`): el instrumento completo, con simulación, video, cámara en vivo, sonido y exportación a MIDI.

## Probar la página

```sh
npm start
```

Abre la dirección que aparece en la terminal. No hay que compilar nada, pero sí servir los archivos: abrir `index.html` con doble clic no funciona, porque usa módulos.

La cámara en vivo necesita `https` o `localhost`. GitHub Pages sirve con `https`: actívalo en *Settings → Pages → Deploy from a branch → main / (root)*.

## Usar la librería

Copia la carpeta `src/`, o instálala desde GitHub:

```sh
npm install github:RodEspinoza/autopista-midi
```

```js
import { TrafficTracker, slotToNotes, createMidiFile } from 'autopista-midi';

const tracker = new TrafficTracker({
  width: 400,
  height: 533,
  lanes: 3,
  // esquinas en fracciones de la imagen:
  // lejos-izquierda, lejos-derecha, cerca-derecha, cerca-izquierda
  road:     [[0.53, 0.22], [0.88, 0.22], [0.72, 0.79], [0.30, 0.79]],
  crossing: [[0.27, 0.84], [0.69, 0.84], [0.65, 0.91], [0.24, 0.92]],
});

const canvas = new OffscreenCanvas(400, 533);
const ctx = canvas.getContext('2d', { willReadFrequently: true });

function onFrame(video) {
  ctx.drawImage(video, 0, 0, 400, 533);
  for (const e of tracker.process(ctx.getImageData(0, 0, 400, 533), performance.now() / 1000)) {
    if (e.type === 'vehicle') play(slotToNotes(e.slot), e.velocity); // play es tuya
    if (e.type === 'step') drum(e.zone);                            // drum también
  }
}
```

`process()` acepta cualquier objeto `{ data, width, height }` con píxeles RGBA, así que en Node sirve la salida de `ffmpeg` u otro decodificador.

### Opciones

| Opción | Por defecto | Qué hace |
| --- | --- | --- |
| `width`, `height` | | Tamaño de los cuadros. Está ajustado para 400 px de ancho. |
| `road` | | Las cuatro esquinas del camino. |
| `crossing` | `null` | Las cuatro esquinas del paso peatonal. |
| `lanes` | `3` | Cantidad de pistas. |
| `line` | `0.62` | Dónde suena la nota: 0 es lejos, 1 es cerca. |
| `zones` | `8` | En cuántas zonas se divide el paso peatonal. |
| `sensitivity` | `6` | De 1 a 10. Más alto detecta objetos con menos contraste. |
| `stabilize` | `true` | Compensa el movimiento de la cámara. |

### Eventos

| Evento | Cuándo | Datos |
| --- | --- | --- |
| `vehicle` | Un vehículo cruza la línea o cambia de pista | `slot`, `trigger`, `size`, `color`, `velocity`, `trackId`, `time` |
| `vehicleEnd` | Un vehículo grande termina de cruzar la línea | `slot`, `duration`, `trackId`, `time` |
| `step` | Un peatón entra a otra zona del paso | `zone`, `trackId`, `time` |
| `lost`, `found` | El estabilizador pierde o recupera la escena | `time` |
| `reset` | La imagen cambió por completo y se vuelve a aprender | `time` |

En `slot`, los números pares son pistas (0, 2, 4…) y los impares son el espacio entre dos pistas (1, 3…). `trigger` es `'line'` o `'laneChange'`, y `size` es `'small'`, `'normal'` o `'large'`. `color` es uno de `VEHICLE_COLORS`.

### Acordes por color

La pista da la fundamental y el color, la forma del acorde. Todos salen de la misma escala, así que combinan entre sí; entre dos pistas suena un acorde de paso.

| Color | Acorde | | Color | Acorde |
| --- | --- | --- | --- | --- |
| Blanco | tríada | | Amarillo | sexta |
| Gris | sus2 | | Verde | quinta y octava |
| Negro | séptima | | Azul | novena |
| Rojo | sus4 | | | |

```js
slotToChord(e.slot, e.color, { root: 60, scale: 'major' }); // [60, 64, 67]
```

Con la opción `chords` puedes cambiar la tabla (`COLOR_CHORDS` es la de fábrica).

### También se exporta

- `createMidiFile(notes, { bpm, quantize, programs, tracks })`: devuelve los bytes de un archivo `.mid`. Con `tracks`, cada instrumento va en su propia pista.
- `Stabilizer`: solo el estabilizador de imagen.
- `RegionDetector`: el detector de una zona cualquiera, para usarlo en algo que no sea una calle.
- `homography`, `isValidQuad`, `applySimilarity`, `SCALES`.

## Llevarlo a Ableton Live

1. En la página, toca **Grabar**, deja pasar el tráfico y toca **Detener**.
2. Toca **Guardar MIDI**. En el teléfono se abre el menú para compartir; en el computador se descarga.
3. Arrastra el `.mid` a un espacio vacío del Arrangement. Aparecen hasta tres pistas: **Autos**, **Buses** y **Peatones**.
4. Pon un instrumento en cada una. La percusión usa notas General MIDI, con el bombo en C1 (36), que es el primer pad de un Drum Rack.

El tempo va en el archivo y en su nombre (`autopista-110bpm.mid`). Con **Ritmo: Al pulso**, las notas caen en la grilla de semicorcheas.

Desde código:

```js
createMidiFile(notes, {
  bpm: 110,
  tracks: [
    { name: 'Autos', channels: [0] },
    { name: 'Peatones', channels: [9] },
  ],
});
```

## Cómo funciona

1. **Estabilizar.** Elige puntos con textura fuera del camino y los busca en cada cuadro. Con eso calcula cuánto se movió, giró o acercó la cámara, siempre respecto del primer cuadro.
2. **Enderezar.** Lleva el camino en perspectiva a una grilla vista desde arriba, donde todas las pistas miden lo mismo.
3. **Separar del fondo.** Aprende cómo se ve la calle vacía y marca lo que cambió. Descuenta los cambios de luz y el temblor en los bordes.
4. **Seguir.** Agrupa las celdas marcadas y une los grupos entre cuadros. Solo cuenta lo que avanza de verdad.
5. **Convertir en eventos.** La pista da la nota, el ancho y el largo dan el tamaño, y la rapidez da la intensidad.

## Límites

- Detecta movimiento y tamaño. No reconoce si algo es un auto, un bus o una persona.
- Necesita aprender el fondo: durante el primer segundo no detecta nada, y conviene empezar con la calle despejada.
- Puede perder notas con autos muy pegados o cuando un vehículo tapa a otro.
- El color es aproximado. Compara la pintura con el asfalto, así que fallan las sombras, la noche y los autos de un gris parecido a la calle.
- Las sombras largas y los árboles que tapan el camino confunden al detector.
- Se probó con una simulación y con recortes de una foto real movidos por computador. Falta medirlo con videos largos de calles reales.

## Privacidad

Todo se procesa en el equipo de quien lo usa y ningún cuadro se envía a otra parte. Si compartes grabaciones para reportar un problema, recuerda que pueden mostrar personas y patentes.

## Desarrollo

```sh
npm test
```

Si cambias algo en `src/`, ejecuta también `npm run stamp`. Actualiza la versión de los módulos en `index.html`, para que los navegadores no usen copias viejas. Una prueba avisa si se te olvida.

Las pruebas dibujan calles sintéticas y revisan qué eventos salen. Necesitan Node 20 o superior.

## Licencia

[MIT](LICENSE)
