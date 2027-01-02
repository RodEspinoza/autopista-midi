import test from 'node:test';
import assert from 'node:assert/strict';
import { currentMap, importMap } from '../scripts/stamp.js';

test('index.html apunta a la versión actual de src/', () => {
  assert.equal(currentMap(), importMap(), 'Cambió src/: ejecuta "npm run stamp" y vuelve a probar');
});
