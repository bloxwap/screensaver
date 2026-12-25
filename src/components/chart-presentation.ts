import { CHART_ANIM_MS, EMIT_MS, WINDOW_MS, evalBezier, tickSpacingFor, type Tick } from '../bloxwap/chart-math';

const usdFormatters = new Map<number, Intl.NumberFormat>();

/** Cached USD currency formatter keyed by fractional digits to avoid per-tick Intl allocations. */
export function formatUsd(value: number, decimals = 2): string {
  const digits = Number.isFinite(decimals) ? Math.min(20, Math.max(0, Math.trunc(decimals))) : 2;
  let formatter = usdFormatters.get(digits);
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    usdFormatters.set(digits, formatter);
  }
  return formatter.format(value);
}

type ChartFrameBuffer = { points: [number, number][]; pool: [number, number][] };

export function createChartFrameBuffer(): ChartFrameBuffer {
  return { points: [], pool: [] };
}

/**
 * Binary-search visible trail points from candles + eased samples and project them
 * into a reusable tuple buffer without per-frame array or object allocations.
 */
export function buildChartPath(
  buffer: ChartFrameBuffer,
  candles: readonly { time: number; close: number }[],
  samples: readonly Tick[],
  params: {
    start: number;
    end: number;
    trailEnd: number;
    pxPerSecond: number;
    shownPrice: number;
    height: number;
    tickPixels: number;
    windowMinutes: number;
  },
): number {
  const { start, end, trailEnd, pxPerSecond, shownPrice, height, tickPixels, windowMinutes } = params;
  let spacing = tickSpacingFor(shownPrice);
  if (
    !Number.isFinite(shownPrice)
    || !Number.isFinite(height)
    || !Number.isFinite(tickPixels)
    || !Number.isFinite(trailEnd)
    || !Number.isFinite(end)
    || !Number.isFinite(pxPerSecond)
    || pxPerSecond <= 0
  ) {
    buffer.points.length = 0;
    return spacing;
  }
  const sampleStartSec = samples.length && Number.isFinite(samples[0].t) ? Math.floor(samples[0].t / 1_000) : Infinity;
  let candleEnd = 0;
  if (candles.length > 0 && candles[0].time < sampleStartSec) {
    if (candles[candles.length - 1].time < sampleStartSec) {
      candleEnd = candles.length;
    } else {
      let lo = 0;
      let hi = candles.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (candles[mid].time < sampleStartSec) lo = mid + 1;
        else hi = mid;
      }
      candleEnd = lo;
    }
  }
  const total = candleEnd + samples.length;
  if (total === 0) {
    buffer.points.length = 0;
    return spacing;
  }
  const timeAt = (index: number) => (index < candleEnd ? candles[index].time * 1_000 : samples[index - candleEnd].t);
  const priceAt = (index: number) => (index < candleEnd ? candles[index].close : samples[index - candleEnd].p);
  let lo = 0;
  let hi = total;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (timeAt(mid) < start) lo = mid + 1;
    else hi = mid;
  }
  const first = lo === total ? total - 1 : Math.max(0, lo - 1);
  if (windowMinutes && Number.isFinite(height) && height > 0 && Number.isFinite(tickPixels) && tickPixels > 0) {
    let halfRange = spacing;
    for (let i = first; i < total; i++) {
      const diff = Math.abs(priceAt(i) - shownPrice);
      if (Number.isFinite(diff) && diff > halfRange) halfRange = diff;
    }
    const scaled = (halfRange / height) * 2.3 * tickPixels;
    const rounded = Math.ceil(scaled * 100) / 100;
    const candidate = Number.isFinite(rounded) ? rounded : scaled;
    if (Number.isFinite(candidate) && candidate > spacing) spacing = candidate;
  }
  const centerY = height / 2;
  const invSpacing = spacing > 0 && Number.isFinite(spacing) ? tickPixels / spacing : 0;
  const finiteInvSpacing = Number.isFinite(invSpacing);
  const msScale = pxPerSecond / 1_000;
  const { points, pool } = buffer;
  let count = 0;
  let prevX = -Infinity;
  for (let i = first; i < total; i++) {
    const x = trailEnd - (end - timeAt(i)) * msScale;
    const price = priceAt(i);
    if (!Number.isFinite(x) || !Number.isFinite(price) || (count > 0 && x <= prevX)) continue;
    const delta = price - shownPrice;
    const offset = finiteInvSpacing ? delta * invSpacing : (delta / spacing) * tickPixels;
    const rawY = delta === 0 ? centerY : centerY - offset;
    const y = Number.isFinite(rawY) ? rawY : (delta > 0 ? -1e100 : 1e100);
    let slot = pool[count];
    if (!slot) {
      slot = [x, y];
      pool[count] = slot;
    } else {
      slot[0] = x;
      slot[1] = y;
    }
    points[count] = slot;
    prevX = x;
    count++;
  }
  points.length = count;
  return spacing;
}

/** Display-only samples; market quotes and stored history retain their observed prices. */
export function createChartPresentation() {
  return { from: NaN, to: NaN, start: 0, value: NaN, time: NaN, sampledAt: -Infinity, ticks: [] as Tick[] };
}

/** Matches apps/app/src/components/trading/live-chart.tsx in the monorepo. */
export function advanceChartPresentation(
  state: ReturnType<typeof createChartPresentation>,
  price: number,
  frameTime: number,
  time: number,
  live: boolean,
  reducedMotion: boolean,
): number {
  if (!Number.isFinite(price)) {
    return state.ticks.at(-1)?.p ?? state.value;
  }
  const hasFiniteFrame = Number.isFinite(frameTime);
  const snap = reducedMotion || !Number.isFinite(state.value) || !hasFiniteFrame;
  if (snap) {
    state.from = state.to = state.value = price;
    state.start = hasFiniteFrame ? frameTime : 0;
  } else if (!Number.isFinite(state.start) || frameTime - state.start >= CHART_ANIM_MS) {
    if (price !== state.to) {
      state.from = state.value;
      state.to = price;
      state.start = frameTime;
    }
  } else {
    // Retarget an active tween without restarting its clock on every book update.
    state.to = price;
  }
  if (!snap && state.from !== state.to) {
    const t = evalBezier(Math.min(1, (frameTime - state.start) / CHART_ANIM_MS));
    const next = state.from + (state.to - state.from) * t;
    state.value = Number.isFinite(next) ? next : state.from * (1 - t) + state.to * t;
  }
  // Freeze the presentation on disconnect instead of rewinding to the server timestamp.
  if (Number.isFinite(time) && (live || !Number.isFinite(state.time))) {
    state.time = Math.max(Number.isFinite(state.time) ? state.time : -Infinity, time);
  }
  if (!Number.isFinite(state.time)) return state.ticks.at(-1)?.p ?? state.value;
  const last = state.ticks.at(-1);
  if (!last || snap || (hasFiniteFrame && (!Number.isFinite(state.sampledAt) || frameTime - state.sampledAt >= EMIT_MS))) {
    const sample = { t: state.time, p: state.value };
    if (last?.t === sample.t) state.ticks[state.ticks.length - 1] = sample;
    else state.ticks.push(sample);
    const cutoff = state.time - WINDOW_MS;
    // Keep one preceding sample so a viewport boundary never creates a gap.
    let drop = 0;
    while (state.ticks.length - drop > 1 && state.ticks[drop + 1].t < cutoff) drop++;
    if (drop > 0) state.ticks.splice(0, drop);
    if (hasFiniteFrame) state.sampledAt = frameTime;
  }
  return state.ticks.at(-1)!.p;
}
