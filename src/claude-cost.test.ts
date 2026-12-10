import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRICES, costOf, priceOf, ratesFor, type Rates } from './claude-cost.ts';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, `${a} vs ${b}`);
const R: Rates = { in: 3e-6, out: 15e-6, cw: 3.75e-6, cw1h: 6e-6, cr: 3e-7 };

test('the table says where it comes from and when', () => {
  assert.match(PRICES.generated, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(PRICES.ccusage, /^\d+\.\d+\.\d+/);
  assert.ok(ratesFor('claude-opus-5-5'));
});

test('plain rates, 5-minute and 1-hour cache writes, fast mode', () => {
  close(priceOf(R, { input: 1000, output: 100, cacheWrite: 2000, cacheRead: 10_000 }), 1000 * 3e-6 + 100 * 15e-6 + 2000 * 3.75e-6 + 10_000 * 3e-7);
  // With the split the 1-hour part goes at twice the input rate, and cache_creation_input_tokens is ignored.
  close(priceOf(R, { input: 0, output: 0, cacheWrite: 999, cacheRead: 0, split: { m5: 100, h1: 200 } }), 100 * 3.75e-6 + 200 * 6e-6);
  close(priceOf({ ...R, fast: 6 }, { input: 1000, output: 0, cacheWrite: 0, cacheRead: 0, speed: 'fast' }), 6 * 1000 * 3e-6);
  close(priceOf({ ...R, fast: 6 }, { input: 1000, output: 0, cacheWrite: 0, cacheRead: 0, speed: 'standard' }), 1000 * 3e-6);
});

test('long context: per bucket past 200k, or the whole request past its threshold', () => {
  const bucket: Rates = { ...R, above: { in: 6e-6, out: 22.5e-6, cw: 7.5e-6, cr: 6e-7 }, tier: 'bucket' };
  close(priceOf(bucket, { input: 250_000, output: 10, cacheWrite: 0, cacheRead: 150_000 }), 200_000 * 3e-6 + 50_000 * 6e-6 + 10 * 15e-6 + 150_000 * 3e-7);
  const request: Rates = { ...R, above: { in: 6e-6, out: 22.5e-6, cw: 7.5e-6, cr: 6e-7 }, tier: 'request', threshold: 100_000 };
  close(priceOf(request, { input: 10, output: 10, cacheWrite: 0, cacheRead: 99_990 }), 10 * 3e-6 + 10 * 15e-6 + 99_990 * 3e-7);
  close(priceOf(request, { input: 10, output: 10, cacheWrite: 0, cacheRead: 99_991 }), 10 * 6e-6 + 10 * 22.5e-6 + 99_991 * 6e-7);
});

test('model names: exact, dated, other spellings, unknown', () => {
  const models = { 'claude-sonnet-5-5': R, 'claude-opus-4': { ...R, in: 1 }, 'claude-opus-4-5': { ...R, in: 2 } };
  assert.equal(ratesFor('claude-sonnet-5-5-20270101', models), R, 'a date suffix');
  assert.equal(ratesFor('claude-sonnet-5.5', models), R, 'dots for dashes');
  assert.equal(ratesFor('anthropic/claude-sonnet-5-5', models), R, 'a provider prefix');
  assert.equal(ratesFor('claude-opus-4-5-20251101', models)!.in, 2, 'the longest that fits');
  assert.equal(ratesFor('claude-opus-4-6', models), null, 'a version is not a date');
  assert.equal(ratesFor('gpt-9', models), null);
  assert.equal(costOf(undefined, { input: 5, output: 5, cacheWrite: 0, cacheRead: 0 }), 0);
  assert.equal(costOf('not-a-model', { input: 5, output: 5, cacheWrite: 0, cacheRead: 0 }), 0);
});
