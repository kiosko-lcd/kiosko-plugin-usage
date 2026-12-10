#!/usr/bin/env node
// Regenerates src/claude-prices.json: the per-token rates ccusage applies to
// each Claude model, measured by running ccusage itself over made-up probe
// transcripts (one tiny session per rate), so the incremental engine prices
// tokens exactly as ccusage did on the day the table was made, without
// downloading anything while it runs.
//
//   node scripts/claude-prices.mjs [--offline] [model …]
//
// Without models it probes the Claude models ccusage knows plus the ones in
// the current table. Needs `ccusage` on the PATH. A dev tool: not shipped.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'src', 'claude-prices.json');
const args = process.argv.slice(2);
const offline = args.includes('--offline');
const asked = args.filter((a) => !a.startsWith('--'));

let previous = { models: {} };
try {
  previous = JSON.parse(readFileSync(out, 'utf8'));
} catch {}

// Plain Anthropic ids (no provider prefix, no region suffix): what Claude Code writes.
const KNOWN = [
  'claude-3-haiku-20240307', 'claude-3-5-haiku-20241022', 'claude-3-5-sonnet-20241022', 'claude-3-7-sonnet-20250219',
  'claude-sonnet-4-20250514', 'claude-opus-4-20250514', 'claude-opus-4-1-20250805', 'claude-sonnet-4-5-20250929', 'claude-haiku-4-5-20251001',
  'claude-opus-4-5-20251101', 'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-opus-4-7', 'claude-opus-4-8',
  'claude-opus-4-1', 'claude-opus-4-5', 'claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-sonnet-4', 'claude-opus-4',
  'claude-opus-5', 'claude-sonnet-5', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5', 'claude-fable-5-1', 'claude-fable-5-2', 'claude-mythos-5',
];
const models = [...new Set(asked.length ? asked : [...KNOWN, ...Object.keys(previous.models)])].sort();

const M = 1_000_000;
// One probe per unknown. `usage` is Claude Code's shape.
const PROBES = {
  in: { input_tokens: 1000, output_tokens: 0 },
  out: { input_tokens: 0, output_tokens: 1000 },
  cw: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1000 },
  cw1h: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1000 } },
  cr: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1000 },
  inBig: { input_tokens: M, output_tokens: 0 },
  outBig: { input_tokens: 0, output_tokens: M },
  cwBig: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: M },
  crBig: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: M },
  // Small input with a long cached context: tells a whole-request tier from a per-bucket one.
  ctx: { input_tokens: 1000, output_tokens: 0, cache_read_input_tokens: 300_000 },
  fast: { input_tokens: 1000, output_tokens: 0, speed: 'fast' },
  // Output inside a long request (output alone never makes a request long).
  outCtx: { input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: M },
};
// Where a whole-request tier starts: one probe just past each usual boundary.
const BOUNDARIES = [32_000, 64_000, 65_536, 96_000, 100_000, 128_000, 131_072, 200_000, 256_000, 272_000, 400_000, 500_000, 1_000_000];
for (const b of BOUNDARIES) PROBES[`past${b}`] = { input_tokens: 1000, output_tokens: 0, cache_read_input_tokens: b + 1 - 1000 };

const root = mkdtempSync(join(tmpdir(), 'claude-prices-'));
try {
  const ts = new Date(Date.now() - 86_400_000).toISOString();
  const dir = join(root, 'projects', 'probe');
  mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const model of models) {
    for (const [probe, usage] of Object.entries(PROBES)) {
      n++;
      const line = { timestamp: ts, version: '2.0.0', sessionId: `s${n}`, requestId: `req_${n}`, type: 'assistant', message: { id: `msg_${n}`, model, role: 'assistant', usage } };
      writeFileSync(join(dir, `${encodeURIComponent(model)}~${probe}.jsonl`), JSON.stringify(line) + '\n');
    }
  }
  const raw = execFileSync('ccusage', ['claude', 'session', '--json', ...(offline ? ['--offline'] : [])], { env: { ...process.env, CLAUDE_CONFIG_DIR: root }, maxBuffer: 64 * M, encoding: 'utf8' });
  const sessions = JSON.parse(raw).sessions ?? [];
  const cost = new Map();
  for (const s of sessions) cost.set(String(s.sessionId), s.totalCost ?? 0);
  // Session rows are keyed by the transcript's file name.
  const get = (model, probe) => cost.get(`${encodeURIComponent(model)}~${probe}`) ?? cost.get(`${model}~${probe}`) ?? 0;
  const version = execFileSync('ccusage', ['--version'], { encoding: 'utf8' }).trim().split(/\s+/).pop();
  const table = {};
  for (const model of models) {
    const c = (p) => get(model, p);
    const rate = { in: c('in') / 1000, out: c('out') / 1000, cw: c('cw') / 1000, cw1h: c('cw1h') / 1000, cr: c('cr') / 1000 };
    if (!rate.in && !rate.out) continue; // ccusage has no price for it
    const above = (big, base) => {
      const v = (big - 200_000 * base) / 800_000;
      return Math.abs(big - M * base) < 1e-9 ? undefined : v;
    };
    const tiers = { in: above(c('inBig'), rate.in), out: above(c('outBig'), rate.out), cw: above(c('cwBig'), rate.cw), cr: above(c('crBig'), rate.cr) };
    const entry = { ...rate };
    if (Object.values(tiers).some((v) => v !== undefined)) {
      entry.above = Object.fromEntries(Object.entries(tiers).filter(([, v]) => v !== undefined));
      // Per bucket (LiteLLM's marginal rule) unless the small input of `ctx` was billed at the high rate.
      const perBucket = 1000 * rate.in + (300_000 > 200_000 && tiers.cr !== undefined ? 200_000 * rate.cr + 100_000 * tiers.cr : 300_000 * rate.cr);
      entry.tier = Math.abs(c('ctx') - perBucket) < 1e-9 ? 'bucket' : 'request';
      if (entry.tier === 'request') {
        // The first boundary whose probe was billed at the high rate.
        const low = (b) => Math.abs(c(`past${b}`) - (1000 * rate.in + (b + 1 - 1000) * rate.cr)) < 1e-9;
        entry.threshold = BOUNDARIES.find((b) => !low(b)) ?? 200_000;
        // Whole request at the high rates: recompute them from the probes, which were all past 200k.
        const crHigh = c('crBig') / M;
        entry.above = { in: c('inBig') / M, out: (c('outCtx') - M * crHigh) / 1000, cw: c('cwBig') / M, cr: crHigh };
      }
    }
    const fast = c('fast') / (1000 * rate.in);
    if (rate.in && Math.abs(fast - 1) > 1e-9) entry.fast = Math.round(fast * 1000) / 1000;
    table[model] = JSON.parse(JSON.stringify(entry, (_, v) => (typeof v === 'number' ? Number(v.toPrecision(10)) : v)));
  }
  const result = {
    note: 'Per-token USD rates ccusage applied to each Claude model, measured with scripts/claude-prices.mjs. ccusage takes them from LiteLLM and models.dev.',
    generated: new Date().toISOString().slice(0, 10),
    ccusage: version,
    offline,
    models: table,
  };
  writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  console.log(`${Object.keys(table).length} models → ${out}`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
