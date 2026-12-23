/**
 * Painting usage: the old right-hand "Consumo" rail (limit windows or spend
 * bars, tokens today by model) and the spend-per-block sparkline. The
 * measurements are the original rail's (356 px wide, ~300 px of body),
 * scaled to the box.
 */
import type { Graphics, Localized, RenderContext } from '@kiosko/sdk';
import type { UsageSnapshot } from './ccusage.ts';
import { money, percent, tokens } from './format.ts';

type Ctx = Pick<RenderContext<unknown, unknown>, 'box' | 'theme' | 'kit' | 'now' | 't' | 'sources' | 'fmt'>;

export const USAGE_SOURCE = 'usage/ccusage';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export const TEXT = {
  block: { en: '5 h window', es: 'Ventana 5 h', de: '5-h-Fenster', 'zh-Hant': '5 h 時段', 'zh-Hans': '5 h 窗口' },
  week: { en: 'Week', es: 'Semana', de: 'Woche', 'zh-Hant': '本週', 'zh-Hans': '本周' },
  day: { en: 'Today', es: 'Hoy', de: 'Heute', 'zh-Hant': '今天', 'zh-Hans': '今天' },
  month: { en: 'Month', es: 'Mes', de: 'Monat', 'zh-Hant': '本月', 'zh-Hans': '本月' },
  resetsIn: { en: 'resets in {t}', es: 'reinicia en {t}', de: 'Reset in {t}', 'zh-Hant': '{t}後重設', 'zh-Hans': '{t}后重置' },
  of: { en: 'of {cap}', es: 'de {cap}', de: 'von {cap}', 'zh-Hant': '上限 {cap}', 'zh-Hans': '上限 {cap}' },
  tokensToday: { en: 'Tokens today', es: 'Tokens hoy', de: 'Tokens heute', 'zh-Hant': '今日 token', 'zh-Hans': '今日 token' },
  noData: { en: 'no ccusage data', es: 'sin datos de ccusage', de: 'keine ccusage-Daten', 'zh-Hant': '無 ccusage 資料', 'zh-Hans': '无 ccusage 数据' },
  peak: { en: 'peak {v}', es: 'pico {v}', de: 'Spitze {v}', 'zh-Hant': '峰值 {v}', 'zh-Hans': '峰值 {v}' },
  current: { en: 'now {v}', es: 'ahora {v}', de: 'aktuell {v}', 'zh-Hant': '目前 {v}', 'zh-Hans': '当前 {v}' },
} satisfies Record<string, Localized>;

const fill = (text: string, vars: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

export function usageOf(sources: Record<string, unknown>): UsageSnapshot | undefined {
  const u = sources[USAGE_SOURCE] as UsageSnapshot | undefined;
  return u && typeof u === 'object' && (u.mode === 'max' || u.mode === 'api') ? u : undefined;
}

/** Bar fill, %: amber from `warn`, red from `alert`. */
export interface Thresholds {
  warn: number;
  alert: number;
}

/** Ratios shown by the rail, 0..1. */
export function railRatios(u: UsageSnapshot): number[] {
  return u.mode === 'max' ? (u.windows ?? []).map((w) => w.ratio) : (u.spend ?? []).map((s) => (s.cap > 0 ? s.amount / s.cap : 0));
}

/** Semaphore level of a ratio (0..1) against the thresholds (%). */
export function level(ratio: number, t: Thresholds): 'alert' | 'warn' | 'info' {
  const pct = ratio * 100;
  return pct >= t.alert ? 'alert' : pct >= t.warn ? 'warn' : 'info';
}

function hairline(g: Graphics, x: number, y: number, w: number, color: string): void {
  g.fillStyle = color;
  g.fillRect(x, Math.round(y), w, 1);
}

function quiet(g: Graphics, ctx: Ctx, text: Localized, s: number): void {
  const { box, kit, theme, t } = ctx;
  const o = { size: Math.max(10, Math.round(15 * s)), family: theme.fonts.mono, color: theme.colors.inkFaint };
  kit.drawClipped(g, t(text), box.x, box.y + o.size * 1.2, box.w, o);
}

/** Height a bar takes, with and without its note, at scale 1. */
export const BAR_SLOT = 68;
export const BAR_SLOT_WITH_NOTE = 82;

interface Bar {
  label: string;
  right: string;
  ratio: number;
  note: string | null;
}

/** Label and figure, then the bar, then an optional note, `k` times as tall in a column with room to spare. Returns the next y. */
function drawBar(g: Graphics, ctx: Ctx, x: number, y: number, w: number, bar: Bar, color: string, s: number, k = 1): number {
  const { kit, theme } = ctx;
  const c = theme.colors;
  const right = kit.drawTracked(g, bar.right, x + w, y, { size: Math.round(20 * s * k), family: theme.fonts.monoBold, color, align: 'right' });
  // The words are as wide as the column lets them: they grow less than the figure.
  const ks = Math.min(k, 1.35);
  const labelOpts = { size: Math.round(18 * s * ks), family: theme.fonts.sansBold, tracking: 3 * s, smallCaps: true, color: c.inkDim };
  kit.drawClipped(g, bar.label, x, y, Math.max(0, w - right - 10 * s), labelOpts);
  const barY = Math.round(y + 12 * s * k);
  const barH = Math.round(16 * s * k);
  g.fillStyle = c.bg;
  g.fillRect(x, barY, w, barH);
  g.fillStyle = color;
  g.fillRect(x, barY, Math.max(2, Math.round(w * clamp(bar.ratio, 0, 1))), barH);
  g.strokeStyle = c.surfaceEdge;
  g.lineWidth = 1;
  g.strokeRect(x + 0.5, barY + 0.5, w - 1, barH - 1);
  let next = barY + barH + 20 * s * ks;
  if (bar.note) {
    kit.drawClipped(g, bar.note, x, next, w, { size: Math.max(9, Math.round(14 * s * ks)), family: theme.fonts.mono, color: c.inkFaint });
    next += 14 * s * ks;
  }
  return next + 20 * s * k;
}

function barsOf(ctx: Ctx, u: UsageSnapshot): Bar[] {
  const { t, now, fmt } = ctx;
  if (u.mode === 'max') {
    return (u.windows ?? []).map((win) => ({
      label: t(TEXT[win.id]),
      right: percent(win.ratio),
      ratio: win.ratio,
      // Rounded up: "resets in 0 min" would be a lie until it does.
      note: win.resetsAt ? fill(t(TEXT.resetsIn), { t: fmt.duration(win.resetsAt - now, { round: 'up' }) }) : null,
    }));
  }
  return (u.spend ?? []).map((sp) => ({ label: t(TEXT[sp.id]), right: money(sp.amount), ratio: sp.cap > 0 ? sp.amount / sp.cap : 0, note: fill(t(TEXT.of), { cap: money(sp.cap) }) }));
}

/** Today's tokens and the split by model, from `y` down; `rows` model lines. */
function drawTokens(g: Graphics, ctx: Ctx, u: UsageSnapshot, x: number, y: number, w: number, rows: number, s: number): void {
  const { kit, theme, t } = ctx;
  const c = theme.colors;
  const value = tokens(u.tokensToday ?? 0);
  const vw = kit.drawTracked(g, value, x + w, y, { size: Math.round(18 * s), family: theme.fonts.monoBold, color: c.ink, align: 'right' });
  kit.drawClipped(g, t(TEXT.tokensToday), x, y, Math.max(0, w - vw - 8 * s), { size: Math.round(17 * s), family: theme.fonts.sansBold, tracking: 2.6 * s, smallCaps: true, color: c.inkDim });
  let fy = y + 26 * s;
  const o = { size: Math.max(10, Math.round(14 * s)), family: theme.fonts.mono, color: c.inkFaint };
  for (const m of (u.byModel ?? []).slice(0, rows)) {
    const tw = kit.drawTracked(g, tokens(m.tokens), x + w, fy, { ...o, align: 'right' });
    kit.drawClipped(g, m.model, x, fy, Math.max(0, w - tw - 10 * s), o);
    fy += 22 * s;
  }
}

export interface RailOptions extends Thresholds {
  bars: number;
  models: number;
}

/** The usage rail. Two columns when the box is wide enough, one otherwise. */
export function drawRail(g: Graphics, ctx: Ctx, o: RailOptions): void {
  const { box, theme } = ctx;
  const c = theme.colors;
  let s = clamp(Math.min(box.w / 356, box.h / 300), 0.55, 1.6);
  const u = usageOf(ctx.sources);
  const bars = u ? barsOf(ctx, u).slice(0, o.bars) : [];
  if (!u || (u.stale && !bars.length && !u.tokensToday)) {
    quiet(g, ctx, TEXT.noData, s);
    return;
  }
  const colorOf = (r: number) => ({ alert: c.alert, warn: c.warn, info: c.info })[level(r, o)];
  const models = Math.min(o.models, u.byModel?.length ?? 0);

  // Side by side, the taller column sets the scale.
  const wide = Math.min(box.w / 620, box.h / Math.max(bars.length * BAR_SLOT_WITH_NOTE, 48 + 22 * models));
  const isWide = box.w >= 620 * s && box.w > box.h;
  if (isWide) s = clamp(wide, s, 4);
  const top = box.y + Math.round(16 * s);
  if (isWide) {
    // Wide: bars on the left, tokens on the right, a rule between them.
    const gapW = Math.round(36 * s);
    const leftW = Math.round((box.w - gapW) * 0.6);
    const rx = box.x + leftW + gapW;
    const rw = box.x + box.w - rx;
    let cy = top;
    for (const bar of bars) {
      const room = box.y + box.h - cy;
      if (room < (BAR_SLOT - 20) * s) break;
      cy = drawBar(g, ctx, box.x, cy, leftW, { ...bar, note: room >= (BAR_SLOT_WITH_NOTE - 20) * s ? bar.note : null }, colorOf(bar.ratio), s);
    }
    g.fillStyle = c.surfaceEdge;
    g.fillRect(box.x + leftW + Math.round(gapW / 2), box.y, 1, box.h);
    const rows = Math.max(0, Math.min(models, Math.floor((box.h - 16 * s - 26 * s) / (22 * s)) + 1));
    drawTokens(g, ctx, u, rx, top, rw, rows, s);
    return;
  }

  // Narrow, like the original: bars from the top, tokens anchored at the bottom.
  let rows = models;
  let notes = true;
  let shown = bars.length;
  const footerH = () => (rows > 0 || u.tokensToday !== undefined ? (44 + 22 * rows) * s : 0);
  const barsH = () => (shown ? shown * (notes ? BAR_SLOT_WITH_NOTE : BAR_SLOT) * s - 20 * s : 0);
  // Out of room: models go first, then the notes, then a bar.
  while (top + barsH() + 12 * s > box.y + box.h - footerH()) {
    if (rows > 1) rows--;
    else if (notes && shown) notes = false;
    else if (shown > 1) shown--;
    else if (rows > 0) rows--;
    else break;
  }
  // In a column the bars grow into the empty middle, and the tokens follow them.
  const k = clamp((box.y + box.h - footerH() - top) / Math.max(1, barsH()) / 1.6, 1, 3);
  let cy = box.y + Math.round(16 * s * k);
  for (const bar of bars.slice(0, shown)) cy = drawBar(g, ctx, box.x, cy, box.w, { ...bar, note: notes ? bar.note : null }, colorOf(bar.ratio), s, k);
  const bottom = box.y + box.h - footerH();
  const footerTop = k > 1 ? Math.min(bottom, cy) : bottom;
  if (footerTop >= cy - 20 * s) {
    hairline(g, box.x, footerTop, box.w, c.surfaceEdge);
    drawTokens(g, ctx, u, box.x, footerTop + 26 * s, box.w, rows, s);
  }
}

/** The spend of the last `blocks` 5-hour blocks, as bars; the running block one step brighter. */
export function drawBlocks(g: Graphics, ctx: Ctx, blocks: number): void {
  const { box, kit, theme, t } = ctx;
  const c = theme.colors;
  const s = clamp(Math.min(box.h / 200, box.w / 300), 0.6, 1.5);
  const points = (usageOf(ctx.sources)?.blockHistory ?? []).slice(-Math.max(1, blocks));
  if (!points.length) {
    quiet(g, ctx, TEXT.noData, s);
    return;
  }
  const o = { size: Math.max(10, Math.round(14 * s)), family: theme.fonts.mono, color: c.inkFaint };
  const head = box.y + o.size;
  const peak = Math.max(...points.map((p) => p.cost));
  const pw = kit.drawTracked(g, fill(t(TEXT.peak), { v: money(peak) }), box.x + box.w, head, { ...o, align: 'right' });
  const active = points.find((p) => p.active);
  if (active) kit.drawClipped(g, fill(t(TEXT.current), { v: money(active.cost) }), box.x, head, Math.max(0, box.w - pw - 12 * s), { ...o, color: c.inkDim });
  const top = Math.round(head + 12 * s);
  const h = box.y + box.h - top;
  for (const bar of kit.sparkBars(points.map((p) => p.cost), box.w, h, { gap: Math.max(1, Math.round(3 * s)) })) {
    // The running block stands out by one step of ink, not by a state
    // colour: the semaphore is the language of the sessions.
    g.fillStyle = points[bar.index]?.active ? c.inkDim : c.inkFaint;
    g.fillRect(box.x + bar.x, top + bar.y, bar.w, bar.h);
  }
}
