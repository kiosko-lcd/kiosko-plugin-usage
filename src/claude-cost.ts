/**
 * What ccusage charges for one Claude record, from a table of rates
 * measured with ccusage itself (`scripts/claude-prices.mjs`, dated inside
 * `claude-prices.json`), so nothing is downloaded while Kiosko runs. The
 * formulas are ccusage's `calculate_cost_from_pricing` and its fuzzy model
 * lookup (MIT, see NOTICE; `rust/crates/ccusage-core/src/{cost,pricing}.rs`,
 * v20.0.48).
 */
import table from './claude-prices.json' with { type: 'json' };

export interface TokenUsage {
  input: number;
  output: number;
  /** `cache_creation_input_tokens`. */
  cacheWrite: number;
  cacheRead: number;
  speed?: 'standard' | 'fast';
  /** `cache_creation`: the 5-minute and 1-hour cache writes, when the line splits them. */
  split?: { m5: number; h1: number };
}

export interface Rates {
  in: number;
  out: number;
  cw: number;
  cw1h: number;
  cr: number;
  /** Long-context rates, if the model has them. */
  above?: { in?: number; out?: number; cw?: number; cr?: number };
  /** `bucket`: each kind of token past 200k at the high rate (LiteLLM); `request`: the whole request once its context passes `threshold`. */
  tier?: 'bucket' | 'request';
  threshold?: number;
  /** Fast mode multiplier. */
  fast?: number;
}

export const PRICES = table as { generated: string; ccusage: string; models: Record<string, Rates> };

const THRESHOLD = 200_000;

function tiered(tokens: number, base: number, above: number | undefined): number {
  if (!tokens) return 0;
  return above !== undefined && tokens > THRESHOLD ? THRESHOLD * base + (tokens - THRESHOLD) * above : tokens * base;
}

/** USD of `u` at `r`. */
export function priceOf(r: Rates, u: TokenUsage): number {
  const [m5, h1] = u.split ? [u.split.m5, u.split.h1] : [u.cacheWrite, 0];
  const a = r.above ?? {};
  const cw1hAbove = a.in !== undefined ? a.in * 2 : undefined;
  let cost: number;
  if (r.tier === 'request') {
    const long = u.input + u.cacheRead + m5 + h1 > (r.threshold ?? THRESHOLD);
    const rate = (base: number, hi: number | undefined) => (long ? (hi ?? base) : base);
    cost = u.input * rate(r.in, a.in) + u.output * rate(r.out, a.out) + m5 * rate(r.cw, a.cw) + h1 * rate(r.in * 2, cw1hAbove) + u.cacheRead * rate(r.cr, a.cr);
  } else {
    cost = tiered(u.input, r.in, a.in) + tiered(u.output, r.out, a.out) + tiered(m5, r.cw, a.cw) + tiered(h1, r.in * 2, cw1hAbove) + tiered(u.cacheRead, r.cr, a.cr);
  }
  return u.speed === 'fast' ? cost * (r.fast ?? 1) : cost;
}

const isAlnum = (c: string | undefined) => c !== undefined && /[A-Za-z0-9]/.test(c);
const normalized = (s: string) => s.replace(/[.@]/g, '-');

/** ccusage's `contains_pricing_key`: `key` inside `value` between separators, not eating a version number. */
function containsKey(value: string, key: string): boolean {
  if (!key) return false;
  for (let i = value.indexOf(key); i >= 0; i = value.indexOf(key, i + 1)) {
    if (isAlnum(value[i - 1])) continue;
    const suffix = value.slice(i + key.length);
    if (!suffix) return true;
    if (isAlnum(suffix[0])) continue;
    if (/\d$/.test(key) && (suffix[0] === '-' || suffix[0] === '.')) {
      const digits = /^\d*/.exec(suffix.slice(1))![0].length;
      // `-5` after `opus-4` is another model; `-20251001` is a date.
      if (digits > 0 && !(digits === 8 && !isAlnum(suffix[1 + digits]))) continue;
    }
    return true;
  }
  return false;
}

const cache = new Map<string, Rates | null>();

/** The rates of a model: exact, then its `.`/`@` spelling, then the longest table key it contains (or that contains it). */
export function ratesFor(model: string, models: Record<string, Rates> = PRICES.models): Rates | null {
  if (models === PRICES.models && cache.has(model)) return cache.get(model)!;
  let r: Rates | null = models[model] ?? models[normalized(model)] ?? null;
  if (!r) {
    const nm = normalized(model);
    let best: string | undefined;
    for (const k of Object.keys(models)) {
      const nk = normalized(k);
      if (containsKey(model, k) || containsKey(k, model) || containsKey(nm, nk) || containsKey(nk, nm)) {
        if (!best || k.length > best.length || (k.length === best.length && k < best)) best = k;
      }
    }
    r = best ? models[best]! : null;
  }
  if (models === PRICES.models) cache.set(model, r);
  return r;
}

/** USD of a record without `costUSD`: 0 with no model or no known price, as ccusage. */
export function costOf(model: string | undefined, u: TokenUsage): number {
  if (!model) return 0;
  const r = ratesFor(model);
  return r ? priceOf(r, u) : 0;
}
