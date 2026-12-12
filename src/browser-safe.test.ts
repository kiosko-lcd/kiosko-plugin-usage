import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

// Kiosko's browser demo and its site's 3D view bundle every official plugin, and a
// browser has no Buffer: loading the plugin must not need one (using it inside the
// functions that read the logs is fine, the demo never calls them).
test('the plugin loads where there is no Buffer (the browser demo)', () => {
  const url = new URL('./index.ts', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--conditions=source', '--input-type=module', '-e', `delete globalThis.Buffer; const m = await import(${JSON.stringify(url)}); if (!m.default) throw new Error('no plugin');`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
