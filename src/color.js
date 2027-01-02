/** Colores que distingue el seguidor de vehículos. */
export const VEHICLE_COLORS = ['white', 'gray', 'black', 'red', 'yellow', 'green', 'blue'];

/**
 * Color típico de la zona vacía. El asfalto es casi gris, así que sirve como
 * referencia para descontar el tinte y la intensidad de la luz.
 */
export function groundColor(background, visible) {
  const channels = [[], [], []];
  for (let k = 0; k < visible.length; k += 7) if (visible[k]) for (let c = 0; c < 3; c++) channels[c].push(background[k * 3 + c]);
  return channels.map(v => Math.max(12, v.sort((a, b) => a - b)[v.length >> 1] ?? 100));
}

/** Suma en `votes` lo que se ve en las celdas de un vehículo. Se llama una vez por cuadro. */
export function voteColor(votes, cells, pixels, ground) {
  for (const q of cells) {
    const r = pixels[q * 3] / ground[0], g = pixels[q * 3 + 1] / ground[1], b = pixels[q * 3 + 2] / ground[2];
    const high = Math.max(r, g, b), low = Math.min(r, g, b), spread = high - low;
    votes.total++;
    if (high > 0.5 && spread / high > 0.3) {
      const hue = 60 * (high === r ? ((g - b) / spread + 6) % 6 : high === g ? (b - r) / spread + 2 : (r - g) / spread + 4);
      votes[hue < 18 || hue >= 300 ? 'red' : hue < 70 ? 'yellow' : hue < 165 ? 'green' : 'blue']++;
    } else {
      const light = (r + g + b) / 3;
      votes[light > 1.55 ? 'white' : light < 0.6 ? 'black' : 'gray']++;
    }
  }
}

export const newVotes = () => ({ total: 0, white: 0, gray: 0, black: 0, red: 0, yellow: 0, green: 0, blue: 0 });

/**
 * Decide el color. Vidrios, ruedas y sombras son oscuros en todos los autos, así que
 * basta una parte menor de pintura con color, o de blanco, para que mande.
 */
export function decideColor(votes) {
  if (!votes.total) return null;
  const share = name => votes[name] / votes.total;
  const paint = ['red', 'yellow', 'green', 'blue'].sort((a, b) => votes[b] - votes[a])[0];
  if (share(paint) > 0.22) return paint;
  if (share('white') > 0.24) return 'white';
  return share('black') > 0.5 ? 'black' : 'gray';
}
