import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeConfigDirs, entriesOfLine, parseTimestamp, sessionFromPath, skeleton } from './claude-logs.ts';
import { ClaudeUsage } from './incremental.ts';

const line = (o: Record<string, unknown>) => JSON.stringify({ timestamp: '2026-10-25T02:00:00.000Z', sessionId: 's1', version: '2.1.0', requestId: 'r1', message: { id: 'msg_1', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'made up' }], usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 40 } }, ...o });

test('timestamps: exactly the shapes ccusage accepts', () => {
  assert.equal(parseTimestamp('2026-10-25T02:00:00.000Z'), Date.parse('2026-10-25T02:00:00.000Z'));
  assert.equal(parseTimestamp('2026-10-25T02:00:00Z'), Date.parse('2026-10-25T02:00:00Z'));
  assert.equal(parseTimestamp('2026-10-25T04:00:00+02:00'), Date.parse('2026-10-25T02:00:00Z'));
  assert.equal(parseTimestamp('2026-10-25T00:30:00.250-01:30'), Date.parse('2026-10-25T02:00:00.250Z'));
  for (const bad of ['2026-10-25T02:00:00.123456Z', '2026-10-25 02:00:00Z', '2026-02-30T00:00:00Z', '2026-10-25T24:00:00Z', '2026-10-25T02:00:00z', 12, null]) assert.equal(parseTimestamp(bad), null, String(bad));
});

test('sessions from paths, as ccusage', () => {
  assert.equal(sessionFromPath('/h/.claude/projects/-p/abc.jsonl'), 'abc');
  assert.equal(sessionFromPath('/h/.claude/projects/-p/abc/subagents/agent-1.jsonl'), 'abc');
  assert.equal(sessionFromPath('/h/.claude/projects/-p/abc/other/x.jsonl'), 'other');
});

test('a line: what it keeps, and nothing of the conversation', () => {
  const [e, ...rest] = entriesOfLine(line({}), 'path-session');
  assert.equal(rest.length, 0);
  assert.deepEqual(Object.keys(e!).sort(), ['cost', 'cr', 'cw', 'in', 'model', 'msg', 'out', 'req', 'sid', 'side', 'speed', 'ts']);
  assert.equal(e!.sid, 's1');
  assert.equal(e!.cw, 30);
  assert.ok(e!.cost > 0);
  assert.equal(entriesOfLine(line({ sessionId: undefined }), 'path-session')[0]!.sid, 'path-session');
});

test('lines ccusage leaves out, and the ones it keeps', () => {
  const none = (o: Record<string, unknown>) => assert.deepEqual(entriesOfLine(line(o), 'p'), [], JSON.stringify(o));
  none({ requestId: null });
  none({ costUSD: null });
  none({ version: 'beta' });
  none({ sessionId: '' });
  none({ requestId: 7 });
  none({ timestamp: '2026-10-25T02:00:00.000001Z' });
  none({ message: { id: 'm', usage: { input_tokens: 1 } } });
  none({ message: { id: 'm', usage: { input_tokens: 1, output_tokens: 1.5 } } });
  none({ message: { id: 'm', usage: { input_tokens: 1, output_tokens: 1, speed: 'turbo' } } });
  none({ message: { id: 'm', content: [{ type: 'tool_use', id: null }], usage: { input_tokens: 1, output_tokens: 1 } } });
  assert.equal(entriesOfLine('{not json', 'p').length, 0);
  // Kept: a null elsewhere, a null model inside usage.iterations, an empty cache split.
  assert.equal(entriesOfLine(line({ toolUseResult: { stdout: null }, isSidechain: null }), 'p').length, 1);
  assert.equal(entriesOfLine(line({ message: { id: 'm', model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1, cache_creation: null, iterations: [{ type: 'message', model: null, input_tokens: 1, output_tokens: 1 }] } } }), 'p').length, 1);
  // Synthetic: tokens, no model. Fast: its own name.
  const [syn] = entriesOfLine(line({ message: { id: 'm', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } }), 'p');
  assert.equal(syn!.model, undefined);
  assert.equal(syn!.cost, 0);
  assert.equal(entriesOfLine(line({ message: { id: 'm', model: 'claude-opus-4-6', usage: { input_tokens: 1, output_tokens: 1, speed: 'fast' } } }), 'p')[0]!.model, 'claude-opus-4-6-fast');
  // A stored cost wins.
  assert.equal(entriesOfLine(line({ costUSD: 1.25 }), 'p')[0]!.cost, 1.25);
});

test('a subagent’s progress line echoed in its parent, and advisor turns', () => {
  const progress = JSON.stringify({ type: 'progress', sessionId: 's1', timestamp: '2026-10-25T02:00:01.000Z', data: { message: { timestamp: '2026-10-25T02:00:00.000Z', requestId: 'r9', isSidechain: true, message: { id: 'msg_9', model: 'claude-haiku-5-5', usage: { input_tokens: 2, output_tokens: 3 } } } } });
  const [p] = entriesOfLine(progress, 'x');
  assert.equal(p!.ts, Date.parse('2026-10-25T02:00:00.000Z'));
  assert.equal(p!.side, true);
  assert.equal(p!.req, 'r9');
  const advisor = line({ message: { id: 'msg_2', model: 'claude-sonnet-5', usage: { input_tokens: 1, output_tokens: 1, iterations: [{ type: 'message', input_tokens: 1, output_tokens: 1 }, { type: 'advisor_message', model: 'claude-opus-5', input_tokens: 100, output_tokens: 10 }] } } });
  const es = entriesOfLine(advisor, 'x');
  assert.deepEqual(es.map((e) => [e.msg, e.model, e.in]), [['msg_2', 'claude-sonnet-5', 1], ['msg_2:advisor:0', 'claude-opus-5', 100]]);
});

test('skeleton: long strings emptied, escapes respected, the rest untouched', () => {
  const o = { a: 'x'.repeat(500), b: 'short "quoted" \\ back', c: { d: 'y'.repeat(300) + '\\"' }, n: 5 };
  const s = skeleton(JSON.stringify(o));
  assert.deepEqual(JSON.parse(s), { a: '', b: o.b, c: { d: '' }, n: 5 });
  assert.equal(skeleton('{"a":"unterminated'), '{"a":"unterminated');
});

test('Claude Code folders: typed ones, else $CLAUDE_CONFIG_DIR, else ~/.config/claude and ~/.claude', () => {
  const home = mkdtempSync(join(tmpdir(), 'usage-home-'));
  try {
    for (const d of ['.claude', '.claude-work', '.config/claude', 'empty']) mkdirSync(join(home, d, 'projects'), { recursive: true });
    mkdirSync(join(home, 'nothing'));
    assert.deepEqual(claudeConfigDirs([], {}, home), [join(home, '.config/claude'), join(home, '.claude')]);
    assert.deepEqual(claudeConfigDirs([], { XDG_CONFIG_HOME: join(home, 'nothing') }, home), [join(home, '.claude')]);
    assert.deepEqual(claudeConfigDirs([], { CLAUDE_CONFIG_DIR: `${join(home, '.claude-work')}, ~/nothing,~/.claude/projects` }, home), [join(home, '.claude-work'), join(home, '.claude')]);
    assert.deepEqual(claudeConfigDirs(['~/.claude-work', ' ', '~/.claude-work'], { CLAUDE_CONFIG_DIR: join(home, '.claude') }, home), [join(home, '.claude-work')]);
    assert.deepEqual(claudeConfigDirs(['~/nothing'], {}, home), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a /btw sidechain replaying a parent message later, with a new request id: one record (ccusage’s daily report)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-replay-'));
  try {
    mkdirSync(join(dir, 'projects', 'p'), { recursive: true });
    const parent = line({ timestamp: '2026-10-25T02:00:00.000Z' });
    const replay = line({ timestamp: '2026-10-25T02:40:00.000Z', requestId: 'r-btw', isSidechain: true });
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'projects', 'p', 's1.jsonl'), `${replay}\n${parent}\n`);
    const e = new ClaudeUsage({ dirs: [dir], lookbackDays: 0 });
    const s = await e.update(Date.parse('2026-10-26T00:00:00Z'));
    assert.equal(s.records, 1);
    assert.equal(s.replaced, 1, 'the parent replaces the sidechain copy read first');
    assert.equal([...e.dayTotals().values()].reduce((a, d) => a + d.tokens, 0), 100);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
