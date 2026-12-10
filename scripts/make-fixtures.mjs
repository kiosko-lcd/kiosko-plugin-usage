#!/usr/bin/env node
// Writes the made-up Claude Code transcripts in src/fixtures/claude/ and what
// ccusage reports on them (src/fixtures/claude-ccusage.json), for the parity
// tests of the incremental engine. Everything here is invented: projects,
// sessions, ids. Run with ccusage on the PATH:
//
//   node scripts/make-fixtures.mjs
//
// Times are fixed and the time zone is Europe/Madrid, to cross a change of
// clocks (2026-10-25), a week and a month.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'fixtures');
const dir = join(root, 'claude');
rmSync(dir, { recursive: true, force: true });

const files = new Map();
const put = (file, obj) => {
  const line = typeof obj === 'string' ? obj : JSON.stringify(obj);
  files.set(file, [...(files.get(file) ?? []), line]);
};
const u = (input, output, cw = 0, cr = 0, extra = {}) => ({ input_tokens: input, output_tokens: output, cache_creation_input_tokens: cw, cache_read_input_tokens: cr, ...extra });
const A = 'projects/-home-demo-shop/0b5e2a8c-1f0e-4c43-9d1a-aaaaaaaaaaaa.jsonl';
const B = 'projects/-home-demo-shop/0b5e2a8c-1f0e-4c43-9d1a-bbbbbbbbbbbb.jsonl';
const SUB = 'projects/-home-demo-shop/0b5e2a8c-1f0e-4c43-9d1a-aaaaaaaaaaaa/subagents/agent-1.jsonl';
const C = 'projects/-home-demo-blog/7c1d0e44-2b6a-4f7e-8a3b-cccccccccccc.jsonl';
const msg = (ts, sid, id, req, model, usage, extra = {}) => ({
  parentUuid: null === 0 ? 'x' : 'p', isSidechain: false, userType: 'external', cwd: '/home/demo/shop', sessionId: sid, version: '2.1.0', type: 'assistant', uuid: `u-${id}-${ts}`, timestamp: ts,
  ...(req ? { requestId: req } : {}),
  message: { id, type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'Invented reply, nothing real.' }], usage },
  ...extra,
});
const user = (ts, sid, text) => ({ type: 'user', sessionId: sid, version: '2.1.0', timestamp: ts, message: { role: 'user', content: text } });

// Session A, the evening before the clocks go back (CEST, UTC+2).
put(A, user('2026-10-24T21:29:50.000Z', 'sess-a', 'Make up a task.'));
// A streamed reply: the same message twice, the second line with the final count (replaces the first).
put(A, msg('2026-10-24T21:30:00.000Z', 'sess-a', 'msg_a1', 'req_a1', 'claude-opus-5-5', u(12, 5, 4000, 20000)));
put(A, msg('2026-10-24T21:30:02.500Z', 'sess-a', 'msg_a1', 'req_a1', 'claude-opus-5-5', u(12, 340, 4000, 20000)));
// Local midnight passes: 00:30 CEST on the 25th.
put(A, msg('2026-10-24T22:30:00.000Z', 'sess-a', 'msg_a2', 'req_a2', 'claude-opus-5-5', u(3, 120, 1500, 26000)));
// After the change of clocks (01:00 UTC), same local day.
put(A, msg('2026-10-25T01:40:00.000Z', 'sess-a', 'msg_a3', 'req_a3', 'claude-sonnet-5-5', u(8, 900, 0, 31000, { cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2200 } })));
// A /btw sidechain replaying msg_a3 with a new request id at the same time: one record.
put(A, msg('2026-10-25T01:40:00.000Z', 'sess-a', 'msg_a3', 'req_a3_btw', 'claude-sonnet-5-5', u(8, 900, 0, 31000, { cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2200 } }), { isSidechain: true }));
// A stored cost wins over the table (ccusage's auto mode).
put(A, msg('2026-10-25T02:10:00.000Z', 'sess-a', 'msg_a4', 'req_a4', 'claude-opus-5-5', u(1, 50, 0, 9000), { costUSD: 0.5 }));
// Fast mode: its own model name and the multiplier.
put(A, msg('2026-10-25T02:20:00.000Z', 'sess-a', 'msg_a5', 'req_a5', 'claude-opus-4-6', u(40, 600, 1000, 12000, { speed: 'fast' })));
// A synthetic message (an error Claude Code writes itself): tokens count, no model.
put(A, msg('2026-10-25T02:21:00.000Z', 'sess-a', 'msg_a6', 'req_a6', '<synthetic>', u(0, 0)));
// An advisor turn inside the line.
put(A, msg('2026-10-25T02:30:00.000Z', 'sess-a', 'msg_a7', 'req_a7', 'claude-sonnet-5', u(2, 491, 7853, 226584, { iterations: [{ type: 'message', input_tokens: 1, output_tokens: 45, cache_creation_input_tokens: 7192, cache_read_input_tokens: 109696 }, { type: 'advisor_message', model: 'claude-opus-5', input_tokens: 15941, output_tokens: 780, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }] })));
// Past 200k in one bucket (per-bucket tier) and a long request (whole-request tier).
put(A, msg('2026-10-25T02:40:00.000Z', 'sess-a', 'msg_a8', 'req_a8', 'claude-sonnet-4-20250514', u(250000, 1200, 0, 0)));
put(A, msg('2026-10-25T02:41:00.000Z', 'sess-a', 'msg_a9', 'req_a9', 'claude-haiku-5-5', u(500, 300, 100, 150000)));
// Lines ccusage leaves out: a forbidden null, a version that isn't one, microseconds, a spaced "usage": {.
put(A, msg('2026-10-25T02:50:00.000Z', 'sess-a', 'msg_x1', 'req_x1', 'claude-opus-5-5', u(9, 9), { costUSD: null }));
put(A, { ...msg('2026-10-25T02:51:00.000Z', 'sess-a', 'msg_x2', 'req_x2', 'claude-opus-5-5', u(9, 9)), version: 'next' });
put(A, msg('2026-10-25T02:52:00.123456Z', 'sess-a', 'msg_x3', 'req_x3', 'claude-opus-5-5', u(9, 9)));
put(A, JSON.stringify(msg('2026-10-25T02:53:00.000Z', 'sess-a', 'msg_x4', 'req_x4', 'claude-opus-5-5', u(9, 9))).replace('"usage":{', '"usage": {'));
// A null inside the conversation under another key is fine.
put(A, msg('2026-10-25T02:54:00.000Z', 'sess-a', 'msg_a10', 'req_a10', 'claude-opus-5-5', u(5, 60, 0, 30000), { toolUseResult: { stdout: null } }));
// Without a request id, Anthropic ids collapse per session across times.
put(A, msg('2026-10-25T03:00:00.000Z', 'sess-a', 'msg_a11', null, 'claude-opus-5-5', u(4, 70, 0, 31000)));
put(A, msg('2026-10-25T03:00:05.000Z', 'sess-a', 'msg_a11', null, 'claude-opus-5-5', u(4, 70, 0, 31000)));
// A gateway's id repeated at other times: each counts.
put(A, msg('2026-10-25T03:05:00.000Z', 'sess-a', 'gw-1', null, 'claude-opus-5-5', u(6, 10, 0, 1000)));
put(A, msg('2026-10-25T03:06:00.000Z', 'sess-a', 'gw-1', null, 'claude-opus-5-5', u(6, 11, 0, 1000)));
// A subagent: its own transcript, and the parent's progress line echoing it.
put(SUB, { ...msg('2026-10-25T02:35:00.000Z', 'sess-a', 'msg_s1', 'req_s1', 'claude-haiku-5-5', u(30, 200, 900, 8000)), isSidechain: true, agentId: 'agent-1' });
put(A, { type: 'progress', sessionId: 'sess-a', version: '2.1.0', timestamp: '2026-10-25T02:35:00.400Z', data: { message: { type: 'assistant', timestamp: '2026-10-25T02:35:00.000Z', requestId: 'req_s1', isSidechain: true, message: { id: 'msg_s1', model: 'claude-haiku-5-5', role: 'assistant', content: [], usage: u(30, 200, 900, 8000) } } } });
// A half-written last line is not counted until it is whole (here, never: it isn't JSON).
// (The incremental tests append to copies of these files; ccusage sees them as they are.)

// More than 5 hours later: a new block. A dated name of a known model.
put(A, msg('2026-10-25T09:15:00.000Z', 'sess-a', 'msg_a12', 'req_a12', 'claude-sonnet-5-5-20270101', u(10, 400, 3000, 40000)));
put(A, msg('2026-10-25T13:50:00.000Z', 'sess-a', 'msg_a13', 'req_a13', 'claude-opus-5-5', u(7, 800, 6000, 52000)));
// Still within 5 h of the last record but past 5 h from the block's start: another block.
put(A, msg('2026-10-25T14:30:00.000Z', 'sess-a', 'msg_a14', 'req_a14', 'claude-opus-5-5', u(2, 90, 0, 60000)));

// Session B resumes A: it starts with a copy of A's messages, then its own.
put(B, msg('2026-10-24T21:30:02.500Z', 'sess-b', 'msg_a1', 'req_a1', 'claude-opus-5-5', u(12, 340, 4000, 20000)));
put(B, msg('2026-10-24T22:30:00.000Z', 'sess-b', 'msg_a2', 'req_a2', 'claude-opus-5-5', u(3, 120, 1500, 26000)));
put(B, msg('2026-10-26T08:00:00.000Z', 'sess-b', 'msg_b1', 'req_b1', 'claude-opus-5-5', u(15, 1500, 9000, 80000)));
put(B, msg('2026-10-26T10:00:00.000Z', 'sess-b', 'msg_b2', 'req_b2', 'claude-opus-5-5', u(5, 2500, 3000, 95000)));

// Another project, across the end of the month and into a new week.
put(C, msg('2026-10-31T22:59:00.000Z', 'sess-c', 'msg_c1', 'req_c1', 'claude-opus-5-5', u(9, 700, 2000, 40000)));
put(C, msg('2026-10-31T23:01:00.000Z', 'sess-c', 'msg_c2', 'req_c2', 'claude-opus-5-5', u(9, 650, 1000, 42000)));
put(C, msg('2026-11-02T07:30:00.000Z', 'sess-c', 'msg_c3', 'req_c3', 'claude-sonnet-5-5', u(4, 300, 500, 20000)));
put(C, msg('2026-11-02T07:45:00.000Z', 'sess-c', 'msg_c4', 'req_c4', 'claude-haiku-5-5', u(20, 100, 0, 5000)));

for (const [file, lines] of files) {
  const p = join(dir, file);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, lines.join('\n') + '\n');
}

const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, TZ: 'Europe/Madrid' };
const cc = (...args) => JSON.parse(execFileSync('ccusage', ['claude', ...args, '--json'], { env, encoding: 'utf8' }));
const pick = (r) => ({ tokens: r.totalTokens, cost: r.totalCost, models: Object.fromEntries((r.modelBreakdowns ?? []).map((m) => [m.modelName, [m.inputTokens, m.outputTokens, m.cacheCreationTokens, m.cacheReadTokens, m.cost]])) });
const version = execFileSync('ccusage', ['--version'], { encoding: 'utf8' }).trim().split(/\s+/).pop();
const out = {
  note: 'What `ccusage claude <report> --json` printed for src/fixtures/claude (CLAUDE_CONFIG_DIR, TZ=Europe/Madrid). Made by scripts/make-fixtures.mjs.',
  ccusage: version,
  daily: Object.fromEntries(cc('daily').daily.map((r) => [r.date, pick(r)])),
  weekly: Object.fromEntries(cc('weekly', '--start-of-week', 'monday').weekly.map((r) => [r.week, pick(r)])),
  monthly: Object.fromEntries(cc('monthly').monthly.map((r) => [r.month, pick(r)])),
  blocks: cc('blocks').blocks.filter((b) => !b.isGap).map((b) => ({ start: b.startTime, end: b.endTime, tokens: b.totalTokens, cost: b.costUSD, entries: b.entries })),
};
writeFileSync(join(root, 'claude-ccusage.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`${files.size} transcripts, ${Object.keys(out.daily).length} days, ${out.blocks.length} blocks`);
