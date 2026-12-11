/**
 * Claude Code transcripts (`<config>/projects/**.jsonl`), read the way
 * ccusage reads them: which folders, which lines count, what each line
 * holds. Adapted from ccusage's Claude adapter (MIT, see NOTICE):
 * `rust/adapters/claude/src/{lib,daily,paths}.rs` and
 * `rust/crates/ccusage-core/src/{types,date_utils}.rs`, v20.0.48.
 *
 * Privacy: a line carries the conversation. It is parsed (the null rule
 * below needs the whole of it) and dropped at once; an `Entry` keeps only
 * the timestamp, the ids, the model, the token counts and the cost.
 */
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { costOf, type TokenUsage } from './claude-cost.ts';

/** One usage record of a transcript, all that is kept of its line. */
export interface Entry {
  /** ms epoch. */
  ts: number;
  /** The recorded `sessionId`, else the one in the path. */
  sid: string;
  msg?: string;
  req?: string;
  side: boolean;
  /** Has `usage.speed` (any): breaks ties in deduplication. */
  speed: boolean;
  /** As ccusage names it in breakdowns: `-fast` for fast mode, none for `<synthetic>`. */
  model?: string;
  in: number;
  out: number;
  /** Cache writes (5 m + 1 h). */
  cw: number;
  cr: number;
  /** USD: `costUSD` if the line has it (ccusage's `auto` mode), else from the price table. */
  cost: number;
}

/** Folder of a Claude config that holds `projects/`, or null. */
function withProjects(dir: string): string | null {
  try {
    return statSync(join(dir, 'projects')).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

export function expandHome(p: string, home = homedir()): string {
  return p === '~' ? home : p.startsWith('~/') || p.startsWith('~\\') ? join(home, p.slice(2)) : p;
}

/**
 * Claude Code's config folders to read. The ones typed, if any; else
 * ccusage's rule: every folder in `$CLAUDE_CONFIG_DIR` (comma-separated; a
 * `projects` folder stands for its parent) that has `projects/`, else
 * `$XDG_CONFIG_HOME/claude` (`~/.config/claude`) and `~/.claude`.
 */
export function claudeConfigDirs(typed: readonly string[] = [], env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const norm = (raw: string) => {
    const p = expandHome(raw.trim(), home);
    return /[\\/]projects[\\/]?$/.test(p) && existsSync(p) ? p.replace(/[\\/]projects[\\/]?$/, '') : p;
  };
  const pick = (list: string[]) => [...new Set(list.filter(Boolean).map(norm))].filter((d) => withProjects(d));
  const given = typed.map((d) => d.trim()).filter(Boolean);
  if (given.length) return pick(given);
  const fromEnv = env.CLAUDE_CONFIG_DIR?.trim();
  if (fromEnv) return pick(fromEnv.split(','));
  const xdg = env.XDG_CONFIG_HOME?.trim() || join(home, '.config');
  return pick([join(xdg, 'claude'), join(home, '.claude')]);
}

/** The session of a transcript from its path, as ccusage's `extract_session_parts`. */
export function sessionFromPath(path: string): string {
  const parts = path.split(/[\\/]/).filter((p) => p.length);
  const i = parts.lastIndexOf('projects');
  const rel = i >= 0 ? parts.slice(i + 1) : parts;
  const last = rel.at(-1) ?? '';
  const stem = last.endsWith('.jsonl') && last.length > 6 ? last.slice(0, -6) : undefined;
  if (rel.length === 2 && stem) return stem;
  if (rel.length >= 4 && rel[rel.length - 2] === 'subagents') return rel[rel.length - 3]!;
  return rel[rel.length - 2] ?? 'unknown';
}

const DIGITS = /^\d+$/;

/**
 * ccusage's `parse_ts_timestamp`: `YYYY-MM-DDTHH:MM:SS[.mmm](Z|±HH:MM)`,
 * nothing else (no microseconds, no lowercase z).
 */
export function parseTimestamp(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const n = v.length;
  let ms = 0;
  let tz: number;
  if ((n === 20 || n === 25) && (v[19] === 'Z' || v[19] === '+' || v[19] === '-')) tz = 19;
  else if ((n === 24 || n === 29) && v[19] === '.') {
    const frac = v.slice(20, 23);
    if (!DIGITS.test(frac)) return null;
    ms = Number(frac);
    tz = 23;
  } else return null;
  if (v[4] !== '-' || v[7] !== '-' || v[10] !== 'T' || v[13] !== ':' || v[16] !== ':') return null;
  const num = (a: number, b: number) => (DIGITS.test(v.slice(a, b)) ? Number(v.slice(a, b)) : NaN);
  const [y, mo, d, h, mi, s] = [num(0, 4), num(5, 7), num(8, 10), num(11, 13), num(14, 16), num(17, 19)];
  if ([y, mo, d, h, mi, s].some(Number.isNaN) || h > 23 || mi > 59 || s > 59 || mo < 1 || mo > 12 || d < 1) return null;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > dim) return null;
  let off = 0;
  const z = v.slice(tz);
  if (z !== 'Z') {
    if (z.length !== 6 || (z[0] !== '+' && z[0] !== '-') || z[3] !== ':') return null;
    const oh = Number(z.slice(1, 3));
    const om = Number(z.slice(4, 6));
    if (!DIGITS.test(z.slice(1, 3)) || !DIGITS.test(z.slice(4, 6)) || oh > 23 || om > 59) return null;
    off = (oh * 60 + om) * (z[0] === '+' ? 1 : -1);
  }
  const t = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  // Date.UTC maps years 0..99 to 1900+: ccusage doesn't; those never occur, so refuse them.
  if (y < 100) return null;
  return t - off * 60_000;
}

/** `1.2.3…`: digits, dot, digits, dot, a digit. */
export function isSemverPrefix(v: string): boolean {
  return /^\d+\.\d+\.\d/.test(v);
}

/** Fields that may not be `null` anywhere in a line (ccusage drops the line). */
const NON_NULL = new Set(['id', 'cwd', 'model', 'speed', 'costUSD', 'version', 'sessionId', 'requestId', 'isApiErrorMessage', 'cache_read_input_tokens', 'cache_creation_input_tokens']);

function hasForbiddenNull(v: unknown, iterationArrays: unknown[], allowModel = false): boolean {
  if (Array.isArray(v)) {
    const isIter = iterationArrays.includes(v);
    for (const x of v) if (hasForbiddenNull(x, iterationArrays, isIter)) return true;
    return false;
  }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (x === null && NON_NULL.has(k)) {
        if (!(allowModel && k === 'model')) return true;
        continue;
      }
      if (x && typeof x === 'object' && hasForbiddenNull(x, iterationArrays)) return true;
    }
  }
  return false;
}

const isU64 = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const optString = (v: unknown) => v === undefined || v === null || typeof v === 'string';
const optBool = (v: unknown) => v === undefined || v === null || typeof v === 'boolean';
const optNumber = (v: unknown) => v === undefined || v === null || typeof v === 'number';
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** serde's view of `TokenUsageRaw`: null when the line would not deserialize. */
function tokenUsage(u: Record<string, unknown> | null): TokenUsage | null {
  if (!u || !isU64(u.input_tokens) || !isU64(u.output_tokens)) return null;
  const cw = u.cache_creation_input_tokens ?? 0;
  const cr = u.cache_read_input_tokens ?? 0;
  if (!isU64(cw) || !isU64(cr)) return null;
  const speed = u.speed;
  if (speed !== undefined && speed !== null && speed !== 'standard' && speed !== 'fast') return null;
  let split: TokenUsage['split'];
  const cc = u.cache_creation;
  if (cc !== undefined && cc !== null) {
    const c = obj(cc);
    if (!c) return null;
    const m5 = c.ephemeral_5m_input_tokens ?? 0;
    const h1 = c.ephemeral_1h_input_tokens ?? 0;
    if (!isU64(m5) || !isU64(h1)) return null;
    split = { m5, h1 };
  }
  return { input: u.input_tokens, output: u.output_tokens, cacheWrite: cw, cacheRead: cr, ...(speed ? { speed } : {}), ...(split ? { split } : {}) };
}

const cacheWriteCount = (u: TokenUsage) => (u.split ? u.split.m5 + u.split.h1 : u.cacheWrite);

/** The fields one record needs, from the line's top level or, for a subagent's progress line, `data.message`. */
interface Raw {
  timestamp: unknown;
  message: Record<string, unknown>;
  version?: unknown;
  sessionId?: unknown;
  costUSD?: unknown;
  requestId?: unknown;
  isSidechain?: unknown;
}

function direct(d: Record<string, unknown>): Raw | null {
  const m = obj(d.message);
  if (typeof d.timestamp !== 'string' || !m || !obj(m.usage)) return null;
  return { timestamp: d.timestamp, message: m, version: d.version, sessionId: d.sessionId, costUSD: d.costUSD, requestId: d.requestId, isSidechain: d.isSidechain };
}

/** ccusage's daily loader also reads `{"type":"progress","data":{"message":{…}}}`, a subagent's turn echoed in its parent. */
function progress(d: Record<string, unknown>): Raw | null {
  const pm = obj(obj(d.data)?.message);
  const m = obj(pm?.message);
  if (!pm || typeof pm.timestamp !== 'string' || !m || !obj(m.usage)) return null;
  return { timestamp: pm.timestamp, message: m, sessionId: d.sessionId, costUSD: pm.costUSD, requestId: pm.requestId, isSidechain: pm.isSidechain };
}

/** The keys of `NON_NULL` set to `null` anywhere in a raw line (quotes inside strings are escaped, so this can't match there). */
const RAW_NULL = /"(?:id|cwd|model|speed|costUSD|version|sessionId|requestId|isApiErrorMessage|cache_read_input_tokens|cache_creation_input_tokens)"\s*:\s*null/;

/**
 * The line with every string longer than `max` characters emptied: the
 * conversation goes before parsing, so parsing it makes no garbage, and
 * nothing read here is that long. Returns the line itself if it can't tell
 * where a string ends (the parse then fails as it would anyway).
 */
export function skeleton(s: string, max = 200): string {
  const parts: string[] = [];
  let i = 0;
  for (;;) {
    const q = s.indexOf('"', i);
    if (q < 0) {
      parts.push(i ? s.slice(i) : s);
      break;
    }
    let j = q + 1;
    for (;;) {
      const e = s.indexOf('"', j);
      if (e < 0) return s;
      let b = e - 1;
      while (s.charCodeAt(b) === 92) b--;
      if ((e - 1 - b) % 2 === 0) {
        j = e;
        break;
      }
      j = e + 1;
    }
    if (j - q - 1 > max) parts.push(s.slice(i, q), '""');
    else parts.push(s.slice(i, j + 1));
    i = j + 1;
  }
  return parts.length === 1 ? parts[0]! : parts.join('');
}

/** The usage marker ccusage looks for before parsing a line, byte for byte. */
export const USAGE_MARKER = '"usage":{';

/**
 * The records of one transcript line (`[]` if it holds none or isn't JSON).
 * The caller checks `USAGE_MARKER` first.
 */
export function entriesOfLine(line: string, pathSession: string): Entry[] {
  // Lines with a forbidden null take the long way: the whole line, as ccusage (a `model: null` in `usage.iterations` is allowed).
  const full = line.includes('null') && RAW_NULL.test(line);
  let d: unknown;
  try {
    d = JSON.parse(full ? line : skeleton(line));
  } catch {
    return [];
  }
  const root = obj(d);
  if (!root) return [];
  if (full) {
    const iters = [obj(obj(root.message)?.usage)?.iterations, obj(obj(obj(obj(root.data)?.message)?.message)?.usage)?.iterations].filter(Array.isArray);
    if (hasForbiddenNull(root, iters)) return [];
  }
  const raw = direct(root) ?? progress(root);
  if (!raw) return [];
  const m = raw.message;
  if (!optString(raw.version) || !optString(raw.sessionId) || !optString(raw.requestId) || !optNumber(raw.costUSD) || !optBool(raw.isSidechain)) return [];
  if (!optString(m.model) || !optString(m.id)) return [];
  const usage = tokenUsage(obj(m.usage));
  if (!usage) return [];
  const ts = parseTimestamp(raw.timestamp);
  if (ts === null) return [];
  // is_valid_usage_entry: present strings must not be empty; a version must look like one.
  const version = raw.version as string | undefined;
  const sessionId = raw.sessionId as string | undefined;
  const requestId = raw.requestId as string | undefined;
  const msgId = m.id as string | undefined;
  const model = m.model as string | undefined;
  if (version != null && !isSemverPrefix(version)) return [];
  if (sessionId === '' || requestId === '' || msgId === '' || model === '') return [];
  const sid = sessionId ?? pathSession;
  const side = raw.isSidechain === true;
  const costUSD = typeof raw.costUSD === 'number' ? raw.costUSD : undefined;
  const out: Entry[] = [
    {
      ts,
      sid,
      ...(msgId != null ? { msg: msgId } : {}),
      ...(requestId != null ? { req: requestId } : {}),
      side,
      speed: usage.speed !== undefined,
      ...(model != null && model !== '<synthetic>' ? { model: usage.speed === 'fast' ? `${model}-fast` : model } : {}),
      in: usage.input,
      out: usage.output,
      cw: cacheWriteCount(usage),
      cr: usage.cacheRead,
      cost: costUSD ?? costOf(model, usage),
    },
  ];
  // An advisor model's turns ride in the same line (`usage.iterations`), each a record of its own.
  if (line.includes('"advisor_message"')) {
    const iters = obj(obj(root.message)?.usage)?.iterations;
    if (Array.isArray(iters)) {
      const parsed = iters.map((it) => {
        const o = obj(it);
        return o && typeof o.type === 'string' && optString(o.model) ? { type: o.type, model: o.model as string | undefined, usage: tokenUsage(o) } : null;
      });
      // serde parses the whole array or nothing.
      if (parsed.every((p) => p && p.usage)) {
        let i = 0;
        for (const p of parsed) {
          if (p!.type !== 'advisor_message' || !p!.model) continue;
          const u = p!.usage!;
          out.push({ ts, sid, ...(msgId != null ? { msg: `${msgId}:advisor:${i}` } : {}), ...(requestId != null ? { req: requestId } : {}), side, speed: u.speed !== undefined, model: p!.model, in: u.input, out: u.output, cw: cacheWriteCount(u), cr: u.cacheRead, cost: costOf(p!.model, u) });
          i++;
        }
      }
    }
  }
  return out;
}

/** Total tokens of a record. */
export const totalOf = (e: Pick<Entry, 'in' | 'out' | 'cw' | 'cr'>) => e.in + e.out + e.cw + e.cr;

