/**
 * Pone en index.html la huella del contenido de src/. Así el navegador nunca mezcla
 * una página nueva con módulos viejos guardados en caché.
 *
 * Uso: npm run stamp, después de cambiar algo en src/.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url), page = new URL('index.html', root);

/** El import map que corresponde al contenido actual de src/. */
export function importMap() {
  const files = readdirSync(new URL('src/', root)).filter(f => f.endsWith('.js')).sort(), hash = createHash('sha256');
  for (const f of files) hash.update(f).update(readFileSync(new URL(`src/${f}`, root), 'utf8').replaceAll('\r\n', '\n'));
  const v = hash.digest('hex').slice(0, 10);
  const imports = Object.fromEntries(files.map(f => [`./src/${f}`, `./src/${f}?v=${v}`]));
  return `<script type="importmap">${JSON.stringify({ imports })}</script>`;
}

export const currentMap = () => readFileSync(page, 'utf8').match(/<script type="importmap">.*?<\/script>/s)?.[0];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(page, readFileSync(page, 'utf8').replace(/<script type="importmap">.*?<\/script>/s, () => importMap()));
  console.log('index.html actualizado');
}
