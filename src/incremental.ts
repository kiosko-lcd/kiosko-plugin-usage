/**
 * Claude Code usage, kept up to date incrementally instead of running
 * ccusage over the whole history every minute.
 *
 * Each pass stats the transcripts (`<config>/projects/**.jsonl`), reads only
 * the bytes added since the last pass (line by line, a half-written line
 * waits for the next one), and folds each new record into running totals:
 * per day (with its models), per 5-hour block, and from the days per week
 * and month. The state (read positions, totals, and the deduplication keys
 * of the window the snapshot looks at) lives in the plugin's data folder and
 * is picked up again after a restart, so a cold read of the whole history
 * happens once.
 *
 * The numbers follow ccusage (MIT, see NOTICE): which lines count and what
 * they cost (`claude-logs.ts`, `claude-cost.ts`), its deduplication (a
 * message id plus its request id; sessions resumed or forked repeat earlier
 * messages; `/btw` sidechains replay their parent's), its 5-hour blocks
 * (start on the hour, a new block after 5 h or a 5 h gap) and its calendar
 * in the local time zone. Adapted from `rust/adapters/claude/src/daily.rs`
 * and `rust/crates/ccusage/src/blocks.rs`, v20.0.48. Deliberate differences:
 *
 * - Totals never go down: a transcript Claude Code deletes (after 30 days by
 *   default) keeps counting, where ccusage would forget it.
 * - The deduplication keys of records older than two hours are kept as
 *   48-bit hashes, without the record: a later copy of one is dropped, never
 *   allowed to replace it (ccusage keeps the copy with more tokens; on real
 *   logs every such replacement came within minutes).
 * - Records older than the window the snapshot needs are ignored.
 */
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, writeSync, unlinkSync, type Dirent } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { CcusageBlock, CcusagePeriodRow, Reports } from './ccusage.ts';
import { entriesOfLine, sessionFromPath, totalOf, USAGE_MARKER, type Entry } from './claude-logs.ts';
import { PRICES } from './claude-cost.ts';

export const HOUR = 3_600_000;
export const DAY = 86_400_000;
const BLOCK = 5 * HOUR;
/** Records younger than this keep everything needed to be replaced by a fuller copy. */
export const HOT_MS = 2 * HOUR;
/** Bump to throw away states written by an incompatible engine. */
const ENGINE = 1;
const CHUNK = 256 * 1024;
// Bytes, not a Buffer: this module is loaded by the browser demo too, where there is no Buffer (Buffer.indexOf takes a Uint8Array).
const MARKER = new TextEncoder().encode(USAGE_MARKER);
const NL = 0x0a;

// ---------------------------------------------------------------- calendar

const pad = (n: number) => String(n).padStart(2, '0');
/** `YYYY-MM-DD` in the local time zone, as ccusage dates records. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** Monday of the week of a `YYYY-MM-DD` (ccusage's `weekly` starts on Monday). */
export function weekOf(day: string): string {
  const t = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
  const back = (new Date(t).getUTCDay() + 6) % 7;
  return new Date(t - back * DAY).toISOString().slice(0, 10);
}
/** Local midnight of a local `YYYY-MM-DD`. */
function midnight(day: string): number {
  return new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))).getTime();
}

/**
 * The oldest moment the snapshot looks at: the start of this month (API
 * caps), and the Monday of the week `lookbackDays` back (calibration;
 * 0 = all history). Ten days at least, for the 48 blocks of the sparkline.
 */
export function horizonFor(now: number, lookbackDays: number): number {
  if (lookbackDays <= 0) return 0;
  const today = localDay(now);
  const month = midnight(`${today.slice(0, 7)}-01`);
  const back = midnight(weekOf(localDay(now - Math.max(lookbackDays, 10) * DAY)));
  return Math.min(month, back);
}

// ---------------------------------------------------------------- hashing

/** 48 bits of cyrb53: dedup keys kept as numbers, not strings. */
export function hash48(s: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 & 0xffff) * 0x100000000 + (h1 >>> 0);
}

/** Real Anthropic ids are unique per response; gateways reuse theirs. */
const anthropicId = (id: string) => id.startsWith('msg_') || id.startsWith('resp_');

/** ccusage's exact key: message + request; without a request, also the session (and the time, for gateway ids). */
export function exactKey(e: Pick<Entry, 'msg' | 'req' | 'sid' | 'ts'>): string {
  if (e.req !== undefined) return `x\0${e.msg}\0${e.req}`;
  return anthropicId(e.msg!) ? `s\0${e.msg}\0${e.sid}` : `t\0${e.msg}\0${e.sid}\0${e.ts}`;
}
/** Where a sidechain replay of a message in a session is looked up. */
const routeKey = (msg: string, sid: string) => `r\0${msg}\0${sid}`;

/** ccusage's `should_replace_deduped_daily_entry`. */
export function shouldReplace(c: Entry, x: Entry): boolean {
  if (c.side !== x.side) return x.side;
  const tc = totalOf(c);
  const tx = totalOf(x);
  if (tc !== tx) return tc > tx;
  if (c.cost !== x.cost) return c.cost > x.cost;
  return c.speed && !x.speed;
}

/**
 * Dedup keys of records no longer kept in full: 48-bit hashes with the day
 * of their record, in sorted typed arrays (10 bytes a key) plus a small map
 * of the latest ones, merged in now and then.
 */
export class KeySet {
  private keys = new Float64Array(0);
  private days = new Uint16Array(0);
  private fresh = new Map<number, number>();

  get size(): number {
    return this.keys.length + this.fresh.size;
  }

  get(h: number): number | undefined {
    const f = this.fresh.get(h);
    if (f !== undefined) return f;
    const k = this.keys;
    let lo = 0;
    let hi = k.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = k[mid]!;
      if (v === h) return this.days[mid];
      if (v < h) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }

  set(h: number, day: number): void {
    this.fresh.set(h, day);
    if (this.fresh.size >= 8192) this.compact();
  }

  /** Merges the fresh keys into the arrays. */
  compact(): void {
    if (!this.fresh.size) return;
    const add = [...this.fresh.keys()].sort((a, b) => a - b);
    const n = this.keys.length;
    const keys = new Float64Array(n + add.length);
    const days = new Uint16Array(n + add.length);
    let i = 0;
    let j = 0;
    let o = 0;
    while (i < n || j < add.length) {
      const a = i < n ? this.keys[i]! : Infinity;
      const b = j < add.length ? add[j]! : Infinity;
      if (a === b) {
        // Already there: the fresh day wins.
        keys[o] = b;
        days[o++] = this.fresh.get(b)!;
        i++;
        j++;
      } else if (a < b) {
        keys[o] = a;
        days[o++] = this.days[i++]!;
      } else {
        keys[o] = b;
        days[o++] = this.fresh.get(b)!;
        j++;
      }
    }
    this.keys = keys.subarray(0, o).slice();
    this.days = days.subarray(0, o).slice();
    this.fresh.clear();
  }

  /** Drops the keys of days before `day`. */
  prune(day: number): void {
    this.compact();
    let o = 0;
    for (let i = 0; i < this.keys.length; i++) {
      if (this.days[i]! < day) continue;
      this.keys[o] = this.keys[i]!;
      this.days[o++] = this.days[i]!;
    }
    if (o < this.keys.length) {
      this.keys = this.keys.slice(0, o);
      this.days = this.days.slice(0, o);
    }
  }

  /** The keys of each of `wanted` days. */
  byDay(wanted: Set<number>): Map<number, number[]> {
    this.compact();
    const out = new Map<number, number[]>();
    for (let i = 0; i < this.keys.length; i++) {
      const d = this.days[i]!;
      if (!wanted.has(d)) continue;
      const l = out.get(d) ?? [];
      l.push(this.keys[i]!);
      out.set(d, l);
    }
    return out;
  }

  clear(): void {
    this.keys = new Float64Array(0);
    this.days = new Uint16Array(0);
    this.fresh.clear();
  }
}

// ---------------------------------------------------------------- state

/** Tokens and cost of a model in a day: input, output, cache writes, cache reads, USD. */
type Counts = [number, number, number, number, number];
interface DayAgg {
  c: Counts;
  models: Record<string, Counts>;
}
/** One record in a block not closed yet. */
interface Item {
  ts: number;
  c: number;
  t: number;
  /** Its block, once closed. */
  blk?: Closed;
}
/** A finished block: start, last record, USD, tokens. */
interface Closed {
  s: number;
  l: number;
  c: number;
  t: number;
}
interface Rec {
  e: Entry;
  item: Item;
  hashes: number[];
}
interface FileState {
  ino: number;
  size: number;
  mtime: number;
  pos: number;
}

export interface PassStats {
  files: number;
  read: number;
  bytes: number;
  lines: number;
  records: number;
  duplicates: number;
  replaced: number;
  /** Copies of records whose full form was no longer kept. */
  coldDuplicates: number;
  /** Records older than the window. */
  old: number;
  resets: number;
  ms: number;
}

const zero = (): Counts => [0, 0, 0, 0, 0];
const blank = (): PassStats => ({ files: 0, read: 0, bytes: 0, lines: 0, records: 0, duplicates: 0, replaced: 0, coldDuplicates: 0, old: 0, resets: 0, ms: 0 });

export interface EngineOptions {
  /** Claude config folders (each with `projects/`). */
  dirs: string[];
  /** Calibration window; 0 = all history. */
  lookbackDays: number;
  /** Where the state is kept (the plugin's `dataDir`); none = memory only. */
  stateDir?: string;
  log?: (msg: string) => void;
}

/** Day number (UTC) of a timestamp: buckets for the dedup keys on disk. */
const dayNo = (ms: number) => Math.floor(ms / DAY);

export class ClaudeUsage {
  readonly o: EngineOptions;
  horizon = 0;
  private files = new Map<string, FileState>();
  private days = new Map<string, DayAgg>();
  private closed: Closed[] = [];
  private recent: Item[] = [];
  /** Start of the block still open: older records go to the closed ones. */
  private openStart = -Infinity;
  private hot: Rec[] = [];
  private exactHot = new Map<number, Rec>();
  private allHot = new Map<number, Rec>();
  private sideHot = new Map<number, Rec>();
  private exactCold = new KeySet();
  private allCold = new KeySet();
  private sideCold = new KeySet();
  /** First day of the dedup keys kept, for pruning once a day. */
  private prunedDay = 0;
  private dirtyDays = new Set<number>();
  private loaded = false;
  private lastSave = 0;
  private dirty = false;
  stats: PassStats = blank();
  /** Last comparison with ccusage (`verify`). */
  verify?: { at: number; days: number; tokens: number; cost: number };

  constructor(o: EngineOptions) {
    this.o = o;
  }

  private get statePath() {
    return this.o.stateDir ? join(this.o.stateDir, `claude-${hash48(JSON.stringify(this.o.dirs)).toString(36)}`) : undefined;
  }

  // ------------------------------------------------------------ records

  /** Folds one record in. */
  add(e: Entry): void {
    const s = this.stats;
    if (e.ts < this.horizon) {
      s.old++;
      return;
    }
    let exactH: number | undefined;
    let found: Rec | number | undefined;
    if (e.msg !== undefined) {
      exactH = hash48(exactKey(e));
      found = this.exactHot.get(exactH) ?? this.exactCold.get(exactH);
      if (found === undefined) {
        const rh = hash48(routeKey(e.msg, e.sid));
        found = e.side ? (this.allHot.get(rh) ?? this.allCold.get(rh)) : (this.sideHot.get(rh) ?? this.sideCold.get(rh));
      }
    }
    if (found !== undefined) {
      s.duplicates++;
      if (typeof found === 'number') {
        s.coldDuplicates++;
        return;
      }
      const x = found;
      if (x.e.sid !== e.sid) {
        // A copy from another session: later replays may come through either.
        for (const sid of [e.sid, x.e.sid]) {
          const rh = hash48(routeKey(e.msg!, sid));
          if (!this.allHot.has(rh)) this.allHot.set(rh, x);
          if (!this.sideHot.has(rh)) this.sideHot.set(rh, x);
        }
      }
      if (!shouldReplace(e, x.e)) return;
      s.replaced++;
      this.apply(x.e, -1);
      const prev = x.e;
      x.e = e;
      this.apply(e, 1);
      const t = totalOf(e);
      if (x.item.blk) {
        x.item.blk.c += e.cost - x.item.c;
        x.item.blk.t += t - x.item.t;
      } else x.item.ts = e.ts;
      x.item.c = e.cost;
      x.item.t = t;
      if (!x.hashes.includes(exactH!)) {
        x.hashes.push(exactH!);
        this.exactHot.set(exactH!, x);
      }
      if (prev.sid !== e.sid || prev.side !== e.side || prev.msg !== e.msg) {
        const rh = hash48(routeKey(e.msg!, e.sid));
        this.allHot.set(rh, x);
        if (e.side) this.sideHot.set(rh, x);
      }
      this.dirty = true;
      return;
    }
    s.records++;
    const item: Item = { ts: e.ts, c: e.cost, t: totalOf(e) };
    this.place(item);
    this.apply(e, 1);
    this.dirty = true;
    if (exactH === undefined) return;
    const rec: Rec = { e, item, hashes: [exactH] };
    this.exactHot.set(exactH, rec);
    const rh = hash48(routeKey(e.msg!, e.sid));
    if (!this.allHot.has(rh)) this.allHot.set(rh, rec);
    if (e.side && !this.sideHot.has(rh)) this.sideHot.set(rh, rec);
    this.hot.push(rec);
  }

  /** Adds (or takes away) a record's tokens and cost to its day. */
  private apply(e: Entry, sign: 1 | -1): void {
    const key = localDay(e.ts);
    let d = this.days.get(key);
    if (!d) this.days.set(key, (d = { c: zero(), models: {} }));
    const add = (c: Counts) => {
      c[0] += sign * e.in;
      c[1] += sign * e.out;
      c[2] += sign * e.cw;
      c[3] += sign * e.cr;
      c[4] += sign * e.cost;
    };
    add(d.c);
    if (e.model !== undefined) {
      const m = (d.models[e.model] ??= zero());
      add(m);
      if (sign < 0 && m[0] === 0 && m[1] === 0 && m[2] === 0 && m[3] === 0 && Math.abs(m[4]) < 1e-12) delete d.models[e.model];
    }
  }

  /** A record into the open block, or into the closed one it falls in. */
  private place(item: Item): void {
    if (item.ts >= this.openStart) {
      this.recent.push(item);
      return;
    }
    const b = this.closedAt(item.ts);
    if (b) {
      b.c += item.c;
      b.t += item.t;
      b.l = Math.max(b.l, item.ts);
      item.blk = b;
    } else this.recent.push(item);
  }

  private closedAt(ts: number): Closed | undefined {
    for (let i = this.closed.length - 1; i >= 0; i--) {
      const b = this.closed[i]!;
      if (b.s <= ts && ts <= b.s + BLOCK) return b;
      if (b.s + BLOCK < ts) break;
    }
    return undefined;
  }

  /** ccusage's `identify_session_blocks` over sorted items. */
  private static groups(items: Item[]): Item[][] {
    const out: Item[][] = [];
    let cur: Item[] = [];
    let start = 0;
    for (const it of items) {
      if (cur.length) {
        const last = cur[cur.length - 1]!.ts;
        if (it.ts - start > BLOCK || it.ts - last > BLOCK) {
          out.push(cur);
          cur = [];
        }
      }
      if (!cur.length) start = Math.floor(it.ts / HOUR) * HOUR;
      cur.push(it);
    }
    if (cur.length) out.push(cur);
    return out;
  }

  /** After a pass: closes the blocks a newer one follows, ages hot records, drops what fell out of the window. */
  private settle(now: number): void {
    this.recent.sort((a, b) => a.ts - b.ts);
    const groups = ClaudeUsage.groups(this.recent);
    if (groups.length > 1) {
      for (const g of groups.slice(0, -1)) {
        const b: Closed = { s: Math.floor(g[0]!.ts / HOUR) * HOUR, l: g[g.length - 1]!.ts, c: 0, t: 0 };
        for (const it of g) {
          b.c += it.c;
          b.t += it.t;
          it.blk = b;
        }
        this.closed.push(b);
      }
      this.closed.sort((a, b) => a.s - b.s);
      this.recent = groups.at(-1)!;
    }
    if (this.recent.length) this.openStart = Math.floor(this.recent[0]!.ts / HOUR) * HOUR;
    this.age(now);
    this.prune();
  }

  /** Hot records old enough keep only their keys. */
  private age(now: number): void {
    const keep: Rec[] = [];
    for (const r of this.hot) {
      if (r.e.ts >= now - HOT_MS) {
        keep.push(r);
        continue;
      }
      const d = dayNo(r.e.ts);
      for (const h of r.hashes) {
        if (this.exactHot.get(h) === r) this.exactHot.delete(h);
        this.exactCold.set(h, d);
      }
      for (const [map, cold] of [
        [this.allHot, this.allCold],
        [this.sideHot, this.sideCold],
      ] as const) {
        const rh = hash48(routeKey(r.e.msg!, r.e.sid));
        if (map.get(rh) === r) {
          map.delete(rh);
          cold.set(rh, d);
        }
      }
      this.dirtyDays.add(d);
    }
    // Aliases of other sessions still pointing at aged records.
    for (const map of [this.allHot, this.sideHot]) {
      for (const [h, r] of map) {
        if (r.e.ts < now - HOT_MS) {
          map.delete(h);
          (map === this.allHot ? this.allCold : this.sideCold).set(h, dayNo(r.e.ts));
        }
      }
    }
    this.hot = keep;
  }

  /** Forgets what is older than the window. */
  private prune(): void {
    if (!this.horizon) return;
    const first = localDay(this.horizon);
    for (const k of this.days.keys()) if (k < first) this.days.delete(k);
    this.closed = this.closed.filter((b) => b.s >= this.horizon - BLOCK);
    const d0 = dayNo(this.horizon) - 1;
    if (d0 > this.prunedDay) {
      for (const m of [this.exactCold, this.allCold, this.sideCold]) m.prune(d0);
      this.prunedDay = d0;
    }
  }

  // ------------------------------------------------------------ files

  /** Listings of the folders under `projects/`, kept while their mtime doesn't change. */
  private dirCache = new Map<string, { mtime: number; files: string[]; dirs: string[] }>();
  private listCache: string[] = [];

  /** Every transcript, sorted by path (ccusage's order). Reads a folder again only when it changed. */
  private list(): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    let changed = false;
    const walk = (dir: string) => {
      let mtime: number;
      try {
        mtime = statSync(dir).mtimeMs;
      } catch {
        changed ||= this.dirCache.delete(dir);
        return;
      }
      seen.add(dir);
      let c = this.dirCache.get(dir);
      if (!c || c.mtime !== mtime) {
        changed = true;
        let ents: Dirent[];
        try {
          ents = readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        c = { mtime, files: [], dirs: [] };
        for (const d of ents) {
          if (d.isFile() && d.name.endsWith('.jsonl')) c.files.push(join(dir, d.name));
          else if (d.isDirectory()) c.dirs.push(join(dir, d.name));
        }
        this.dirCache.set(dir, c);
      }
      for (const f of c.files) out.push(f);
      for (const d of c.dirs) walk(d);
    };
    for (const d of this.o.dirs) walk(join(d, 'projects'));
    for (const k of this.dirCache.keys())
      if (!seen.has(k)) {
        this.dirCache.delete(k);
        changed = true;
      }
    if (changed || out.length !== this.listCache.length) this.listCache = out.sort();
    return this.listCache;
  }

  /** Reads `path` from `f.pos` up to `size`, whole lines only. */
  private async readFrom(path: string, f: FileState, size: number, mtime: number, now: number): Promise<void> {
    const fh = await open(path, 'r');
    const sid = sessionFromPath(path);
    const s = this.stats;
    try {
      const buf = Buffer.allocUnsafe(CHUNK);
      let pos = f.pos;
      let carry: Buffer[] = [];
      let carryLen = 0;
      while (pos < size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
        if (!bytesRead) break;
        s.bytes += bytesRead;
        let start = 0;
        for (;;) {
          const nl = buf.indexOf(NL, start);
          if (nl < 0 || nl >= bytesRead) break;
          let line = buf.subarray(start, nl);
          if (carryLen) {
            line = Buffer.concat([...carry, line]);
            carry = [];
            carryLen = 0;
          }
          this.line(line, sid);
          start = nl + 1;
        }
        if (start < bytesRead) {
          carry.push(Buffer.from(buf.subarray(start, bytesRead)));
          carryLen += bytesRead - start;
        }
        pos += bytesRead;
      }
      // A last line without its newline: wait for it, unless the file has been still for a minute.
      if (carryLen && now - mtime > 60_000) {
        this.line(Buffer.concat(carry), sid);
        carryLen = 0;
      }
      f.pos = pos - carryLen;
    } finally {
      await fh.close();
    }
  }

  private line(line: Buffer, sid: string): void {
    if (line.indexOf(MARKER) < 0) return;
    this.stats.lines++;
    for (const e of entriesOfLine(line.toString('utf8'), sid)) this.add(e);
  }

  private running?: Promise<PassStats>;

  /** One pass: new bytes in, totals up to date. Never two at once. */
  update(now = Date.now()): Promise<PassStats> {
    return (this.running ??= this.pass(now).finally(() => (this.running = undefined)));
  }

  private async pass(now: number): Promise<PassStats> {
    const t0 = performance.now();
    this.stats = blank();
    if (!this.loaded) this.load(now);
    const horizon = horizonFor(now, this.o.lookbackDays);
    if (horizon > this.horizon) {
      this.horizon = horizon;
      this.prune();
    }
    const seen = new Set<string>();
    for (const path of this.list()) {
      seen.add(path);
      let st;
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      this.stats.files++;
      let f = this.files.get(path);
      if (!f) {
        // Last written before the window: it can't hold anything we count (append-only, a day of margin as ccusage).
        if (st.mtimeMs < this.horizon - DAY) {
          this.files.set(path, { ino: st.ino, size: st.size, mtime: st.mtimeMs, pos: st.size });
          this.dirty = true;
          continue;
        }
        f = { ino: st.ino, size: 0, mtime: 0, pos: 0 };
        this.files.set(path, f);
      }
      if (f.ino !== st.ino || st.size < f.pos) {
        // Replaced or shrunk: read it again; what was counted is recognized as duplicates.
        this.stats.resets++;
        f.pos = 0;
      }
      if (st.size > f.pos) {
        this.stats.read++;
        try {
          await this.readFrom(path, f, st.size, st.mtimeMs, now);
          // A first read of the whole history: don't hold every record in full.
          if (this.hot.length > 4000) this.age(now);
        } catch (err) {
          this.o.log?.(`usage: cannot read a transcript: ${(err as Error).message}`);
        }
      }
      if (f.ino !== st.ino || f.size !== st.size || f.mtime !== st.mtimeMs) this.dirty = true;
      f.ino = st.ino;
      f.size = st.size;
      f.mtime = st.mtimeMs;
    }
    // Deleted transcripts: forget their positions, keep what they added.
    for (const k of this.files.keys())
      if (!seen.has(k)) {
        this.files.delete(k);
        this.dirty = true;
      }
    this.settle(now);
    this.stats.ms = Math.round(performance.now() - t0);
    this.maybeSave(now);
    return this.stats;
  }

  // ------------------------------------------------------------ reports

  /** The same reports ccusage gives (`daily`, `weekly`, `monthly`, `blocks`), for `buildSnapshot`. */
  reports(now: number): Reports {
    const keys = [...this.days.keys()].sort();
    const row = (period: string, ds: DayAgg[]): CcusagePeriodRow => {
      const c = zero();
      const models = new Map<string, Counts>();
      for (const d of ds) {
        for (let i = 0; i < 5; i++) c[i]! += d.c[i]!;
        for (const [m, v] of Object.entries(d.models)) {
          const a = models.get(m) ?? zero();
          for (let i = 0; i < 5; i++) a[i]! += v[i]!;
          models.set(m, a);
        }
      }
      return {
        period,
        totalTokens: c[0] + c[1] + c[2] + c[3],
        totalCost: c[4],
        modelBreakdowns: [...models]
          .map(([modelName, v]) => ({ modelName, inputTokens: v[0], outputTokens: v[1], cacheCreationTokens: v[2], cacheReadTokens: v[3], cost: v[4] }))
          .sort((a, b) => b.cost - a.cost),
      };
    };
    const group = (keyOf: (day: string) => string) => {
      const g = new Map<string, DayAgg[]>();
      for (const k of keys) {
        const p = keyOf(k);
        const list = g.get(p) ?? [];
        list.push(this.days.get(k)!);
        g.set(p, list);
      }
      return [...g].map(([p, ds]) => row(p, ds));
    };
    const daily = keys.map((k) => row(k, [this.days.get(k)!]));
    const iso = (ms: number) => new Date(ms).toISOString();
    const block = (s: number, l: number, c: number, t: number): CcusageBlock => ({ id: iso(s), startTime: iso(s), endTime: iso(s + BLOCK), isActive: now - l < BLOCK && now < s + BLOCK, isGap: false, totalTokens: t, costUSD: c });
    const blocks = this.closed.map((b) => block(b.s, b.l, b.c, b.t));
    for (const g of ClaudeUsage.groups([...this.recent].sort((a, b) => a.ts - b.ts))) {
      let c = 0;
      let t = 0;
      for (const it of g) {
        c += it.c;
        t += it.t;
      }
      blocks.push(block(Math.floor(g[0]!.ts / HOUR) * HOUR, g[g.length - 1]!.ts, c, t));
    }
    return {
      daily: { daily },
      weekly: { weekly: group(weekOf) },
      monthly: { monthly: group((d) => d.slice(0, 7)) },
      blocks: { blocks },
    };
  }

  /** Daily totals, for comparisons: `YYYY-MM-DD` → tokens and USD. */
  dayTotals(): Map<string, { tokens: number; cost: number }> {
    return new Map([...this.days].map(([k, d]) => [k, { tokens: d.c[0] + d.c[1] + d.c[2] + d.c[3], cost: d.c[4] }]));
  }

  // ------------------------------------------------------------ persistence

  private signature() {
    return { engine: ENGINE, prices: `${PRICES.ccusage}/${PRICES.generated}`, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, dirs: this.o.dirs };
  }

  /** Picks the state up, unless it was written by another engine, price table, time zone or set of folders, or for a shorter window. */
  private load(now: number): void {
    this.loaded = true;
    const p = this.statePath;
    if (!p) return;
    let st: any;
    try {
      st = JSON.parse(readFileSync(`${p}.json`, 'utf8'));
    } catch {
      return;
    }
    const sig = this.signature();
    const want = horizonFor(now, this.o.lookbackDays);
    if (JSON.stringify(st.sig) !== JSON.stringify(sig) || (st.horizon ?? 0) > want) {
      this.o.log?.('usage: the saved state is for other settings; reading the history again');
      return;
    }
    try {
      this.horizon = st.horizon;
      this.openStart = st.openStart ?? -Infinity;
      const dirs: string[] = this.o.dirs;
      for (const [k, v] of Object.entries(st.files as Record<string, number[]>)) {
        const i = Number(k.slice(0, k.indexOf('/')));
        this.files.set(join(dirs[i]!, 'projects', k.slice(k.indexOf('/') + 1)), { ino: v[0]!, size: v[1]!, mtime: v[2]!, pos: v[3]! });
      }
      for (const [k, v] of Object.entries(st.days as Record<string, [Counts, Record<string, Counts>]>)) this.days.set(k, { c: v[0], models: v[1] });
      this.closed = (st.closed as number[][]).map(([s, l, c, t]) => ({ s: s!, l: l!, c: c!, t: t! }));
      this.recent = (st.recent as number[][]).map(([ts, c, t]) => ({ ts: ts!, c: c!, t: t! }));
      for (const h of st.hot as { e: Entry; i: number; h: number[] }[]) {
        const item = this.recent[h.i] ?? { ts: h.e.ts, c: h.e.cost, t: totalOf(h.e) };
        const rec: Rec = { e: h.e, item, hashes: h.h };
        this.hot.push(rec);
        for (const x of h.h) this.exactHot.set(x, rec);
        const rh = hash48(routeKey(h.e.msg!, h.e.sid));
        this.allHot.set(rh, rec);
        if (h.e.side) this.sideHot.set(rh, rec);
      }
      this.verify = st.verify;
      this.loadKeys(p);
    } catch (err) {
      this.o.log?.(`usage: the saved state is unreadable (${(err as Error).message}); reading the history again`);
      this.reset();
    }
  }

  private reset(): void {
    this.horizon = 0;
    this.openStart = -Infinity;
    for (const m of [this.files, this.days, this.exactHot, this.allHot, this.sideHot, this.exactCold, this.allCold, this.sideCold]) m.clear();
    this.prunedDay = 0;
    this.closed = [];
    this.recent = [];
    this.hot = [];
  }

  /** Dedup keys on disk: one small file per day, `[n exact][n routes][n sidechain routes]` then 6 bytes per key. */
  private loadKeys(p: string): void {
    let names: string[];
    try {
      names = readdirSync(`${p}.keys`);
    } catch {
      return;
    }
    for (const n of names) {
      const d = Number(n.replace(/\.bin$/, ''));
      if (!Number.isInteger(d)) continue;
      const b = readFileSync(join(`${p}.keys`, n));
      const counts = [b.readUInt32LE(0), b.readUInt32LE(4), b.readUInt32LE(8)];
      let off = 12;
      [this.exactCold, this.allCold, this.sideCold].forEach((m, i) => {
        for (let k = 0; k < counts[i]!; k++, off += 6) m.set(b.readUIntLE(off, 6), d);
      });
    }
    for (const m of [this.exactCold, this.allCold, this.sideCold]) m.compact();
  }

  private maybeSave(now: number): void {
    if (!this.dirty && !this.dirtyDays.size) return;
    if (now - this.lastSave < 60_000 && this.lastSave) return;
    this.save(now);
  }

  /** Writes the state (atomically) and the dedup key files of the days that changed. */
  save(now = Date.now()): void {
    const p = this.statePath;
    if (!p) return;
    try {
      mkdirSync(`${p}.keys`, { recursive: true });
      const dirs = this.o.dirs;
      const files: Record<string, number[]> = {};
      for (const [path, f] of this.files) {
        const i = dirs.findIndex((d) => path.startsWith(join(d, 'projects') + '/') || path.startsWith(join(d, 'projects') + '\\'));
        if (i < 0) continue;
        files[`${i}/${path.slice(join(dirs[i]!, 'projects').length + 1)}`] = [f.ino, f.size, Math.round(f.mtime), f.pos];
      }
      const index = new Map(this.recent.map((it, i) => [it, i]));
      const st = {
        sig: this.signature(),
        savedAt: now,
        horizon: this.horizon,
        openStart: Number.isFinite(this.openStart) ? this.openStart : null,
        files,
        days: Object.fromEntries([...this.days].map(([k, d]) => [k, [d.c, d.models]])),
        closed: this.closed.map((b) => [b.s, b.l, b.c, b.t]),
        recent: this.recent.map((it) => [it.ts, it.c, it.t]),
        hot: this.hot.map((r) => ({ e: r.e, i: index.get(r.item) ?? -1, h: r.hashes })),
        ...(this.verify ? { verify: this.verify } : {}),
      };
      atomicWrite(`${p}.json`, JSON.stringify(st));
      // Key files: the days that changed, and away with the ones out of the window.
      const byDay = new Map<number, number[][]>();
      [this.exactCold, this.allCold, this.sideCold].forEach((m, i) => {
        for (const [d, hs] of m.byDay(this.dirtyDays)) {
          const lists = byDay.get(d) ?? [[], [], []];
          lists[i] = hs;
          byDay.set(d, lists);
        }
      });
      for (const d of this.dirtyDays) {
        const lists = byDay.get(d);
        const file = join(`${p}.keys`, `${d}.bin`);
        if (!lists) {
          try {
            unlinkSync(file);
          } catch {}
          continue;
        }
        const b = Buffer.alloc(12 + 6 * (lists[0]!.length + lists[1]!.length + lists[2]!.length));
        let off = 12;
        lists.forEach((l, i) => {
          b.writeUInt32LE(l.length, i * 4);
          for (const h of l) {
            b.writeUIntLE(h, off, 6);
            off += 6;
          }
        });
        atomicWrite(file, b);
      }
      if (this.horizon) {
        const d0 = dayNo(this.horizon) - 1;
        for (const n of readdirSync(`${p}.keys`)) {
          const d = Number(n.replace(/\.bin$/, ''));
          if (Number.isInteger(d) && d < d0)
            try {
              unlinkSync(join(`${p}.keys`, n));
            } catch {}
        }
      }
      this.dirtyDays.clear();
      this.dirty = false;
      this.lastSave = now;
    } catch (err) {
      this.o.log?.(`usage: cannot save the state: ${(err as Error).message}`);
    }
  }

  /** Bytes of the state on disk, for the logs. */
  stateBytes(): number {
    const p = this.statePath;
    if (!p) return 0;
    let n = 0;
    try {
      n += statSync(`${p}.json`).size;
      for (const f of readdirSync(`${p}.keys`)) n += statSync(join(`${p}.keys`, f)).size;
    } catch {}
    return n;
  }

  /** Records whose full form is kept (memory check). */
  sizes() {
    return { files: this.files.size, days: this.days.size, closed: this.closed.length, recent: this.recent.length, hot: this.hot.length, keys: this.exactCold.size + this.allCold.size + this.sideCold.size };
  }
}

function atomicWrite(path: string, data: string | Buffer): void {
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w');
  try {
    writeSync(fd, data as never);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

