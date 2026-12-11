/**
 * The `usage/ccusage` source: the incremental engine by default (one engine
 * per set of folders and window, for the plugin's life), or ccusage itself
 * when `engine` says so. Both give the same `UsageSnapshot`.
 */
import { PluginError } from '@kiosko/sdk';
import { buildSnapshot, execRunner, readUsage, type Run, type UsageOptions, type UsageSnapshot } from './ccusage.ts';
import { claudeConfigDirs } from './claude-logs.ts';
import { ClaudeUsage, DAY, localDay } from './incremental.ts';

export interface SourceCtx {
  dataDir: string;
  signal: AbortSignal;
  log: (msg: string) => void;
}

const engines = new Map<string, ClaudeUsage>();

/** No Claude Code folder with transcripts: say where it looked. */
class NoClaudeDir extends PluginError {
  constructor(typed: boolean) {
    super(
      typed
        ? {
            en: 'None of the Claude Code folders in the source options has a projects folder',
            es: 'Ninguna de las carpetas de Claude Code de las opciones de la fuente tiene una carpeta projects',
            de: 'Keiner der Claude-Code-Ordner in den Optionen der Datenquelle hat einen Ordner projects',
            'zh-Hant': '資料來源選項中的 Claude Code 資料夾都沒有 projects 資料夾',
            'zh-Hans': '数据源选项中的 Claude Code 文件夹都没有 projects 文件夹',
          }
        : {
            en: 'No Claude Code transcripts found ($CLAUDE_CONFIG_DIR, ~/.config/claude, ~/.claude): use Claude Code once, or set its folders in the source options',
            es: 'No se encuentran transcripciones de Claude Code ($CLAUDE_CONFIG_DIR, ~/.config/claude, ~/.claude): usa Claude Code una vez o pon sus carpetas en las opciones de la fuente',
            de: 'Keine Claude-Code-Transkripte gefunden ($CLAUDE_CONFIG_DIR, ~/.config/claude, ~/.claude): Nutze Claude Code einmal oder trage seine Ordner in den Optionen der Datenquelle ein',
            'zh-Hant': '找不到 Claude Code 對話紀錄（$CLAUDE_CONFIG_DIR、~/.config/claude、~/.claude）：請先使用一次 Claude Code，或在資料來源選項中設定它的資料夾',
            'zh-Hans': '找不到 Claude Code 对话记录（$CLAUDE_CONFIG_DIR、~/.config/claude、~/.claude）：请先使用一次 Claude Code，或在数据源选项中设置它的文件夹',
          },
    );
  }
}

/** Waits for `p`, or fails when `signal` aborts (the work itself goes on, for the next read). */
function untilAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', stop);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', stop);
        reject(e);
      },
    );
  });
}

const verifying = new WeakSet<ClaudeUsage>();
const hooked = new WeakSet<AbortSignal>();

/**
 * Once a day (with `verify`): ccusage's daily report for the last week next
 * to ours, the largest difference kept in the state and logged past 0.5 %
 * or a cent. Today is left out (both move while they run). In the
 * background: the read doesn't wait.
 */
export async function verifyAgainstCcusage(engine: ClaudeUsage, run: Run, now: number, log: (m: string) => void): Promise<void> {
  if (verifying.has(engine) || (engine.verify && now - engine.verify.at < DAY)) return;
  verifying.add(engine);
  try {
    const since = localDay(Math.max(engine.horizon, now - 7 * DAY)).replace(/-/g, '');
    const report = (await run(['claude', 'daily', '--json', '--since', since])) as { daily?: { date?: string; period?: string; totalTokens?: number; totalCost?: number }[] };
    const mine = engine.dayTotals();
    const today = localDay(now);
    let days = 0;
    let tokens = 0;
    let cost = 0;
    for (const r of report.daily ?? []) {
      const day = r.date ?? r.period ?? '';
      if (!day || day >= today) continue;
      days++;
      const m = mine.get(day) ?? { tokens: 0, cost: 0 };
      const dt = Math.abs(m.tokens - (r.totalTokens ?? 0)) / Math.max(1, r.totalTokens ?? 0);
      const dc = Math.abs(m.cost - (r.totalCost ?? 0));
      tokens = Math.max(tokens, dt);
      cost = Math.max(cost, dc);
      if (dt > 0.005 || dc > Math.max(0.01, 0.005 * (r.totalCost ?? 0))) log(`usage: ${day} differs from ccusage: ${m.tokens} tokens and $${m.cost.toFixed(2)} here, ${r.totalTokens} and $${(r.totalCost ?? 0).toFixed(2)} there`);
    }
    engine.verify = { at: now, days, tokens, cost };
    engine.save(now);
  } catch (err) {
    log(`usage: could not compare with ccusage: ${(err as Error).message}`);
    engine.verify = { at: now, days: 0, tokens: -1, cost: -1 };
  } finally {
    verifying.delete(engine);
  }
}

/** The incremental read. */
export async function readIncremental(o: UsageOptions, ctx: SourceCtx, now = Date.now()): Promise<UsageSnapshot> {
  const typed = (o.claudeDirs ?? []).some((d) => d.trim());
  const dirs = claudeConfigDirs(o.claudeDirs ?? []);
  if (!dirs.length) throw new NoClaudeDir(typed);
  const key = JSON.stringify([dirs, o.calibration.lookbackDays, ctx.dataDir]);
  let engine = engines.get(key);
  if (!engine) {
    engine = new ClaudeUsage({ dirs, lookbackDays: o.calibration.lookbackDays, ...(ctx.dataDir ? { stateDir: ctx.dataDir } : {}), log: ctx.log });
    engines.set(key, engine);
  }
  const e = engine;
  const first = !e.horizon;
  // Keep what was read if the source stops (options changed, no widget left, Kiosko quits).
  if (!hooked.has(ctx.signal)) {
    hooked.add(ctx.signal);
    ctx.signal.addEventListener('abort', () => e.save(), { once: true });
  }
  const stats = await untilAbort(e.update(now), ctx.signal);
  if (first || stats.read > 50) ctx.log(`usage: read ${stats.read} transcripts (${Math.round(stats.bytes / 1e6)} MB, ${stats.records} records) in ${stats.ms} ms`);
  if (o.verify) void verifyAgainstCcusage(e, execRunner(o.bin, undefined, { CLAUDE_CONFIG_DIR: dirs.join(',') }), now, ctx.log);
  return buildSnapshot(e.reports(now), o, now);
}

/** ccusage itself, at most once a minute whatever the interval (it walks the whole history every time). */
const lastRun = new Map<string, { at: number; snap: UsageSnapshot }>();
export async function readWithCcusage(o: UsageOptions, ctx: SourceCtx, now = Date.now(), run: Run = execRunner(o.bin, ctx.signal)): Promise<UsageSnapshot> {
  const key = JSON.stringify(o);
  const last = lastRun.get(key);
  if (last && now - last.at < 60_000) return last.snap;
  const snap = await readUsage(o, run, now, ctx.log);
  lastRun.set(key, { at: now, snap });
  return snap;
}

export function readClaudeUsage(o: UsageOptions, ctx: SourceCtx, now = Date.now()): Promise<UsageSnapshot> {
  return o.engine === 'ccusage' ? readWithCcusage(o, ctx, now) : readIncremental(o, ctx, now);
}
