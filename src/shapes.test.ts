// The accounts, the agents and the rail in tiles far from their preferred
// shape: a square, a column and a bar use the room, inside the box.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderWidget } from '@kiosko/sdk/testing';
import { agentsWidget, railWidget, summaryWidget } from './index.ts';

const now = Date.parse('2026-11-05T10:42:00Z');

test('a bar and a column: nothing outside the box, in every language', () => {
  for (const w of [summaryWidget, agentsWidget, railWidget])
    for (const size of [{ w: 1500, h: 350 }, { w: 300, h: 1200 }])
      for (const locale of ['en', 'es', 'de', 'zh-Hans', 'zh-Hant']) {
        const r = renderWidget(w, { now, size, locale });
        assert.deepEqual([r.error, r.outside], [undefined, 0], `${w.id} ${size.w}x${size.h} ${locale}`);
      }
});
