import type { Candle } from '@bloxwap/chart';
import { DEFAULT_ASSET, type AssetSymbol } from '../assets';

export const HISTORY_MS = 60 * 60_000;
export const STALE_MS = 15_000;
export const MAX_POINTS = 3_700;

export type Quote = { price: number; time: number; receivedAt: number };
export type PricePoint = Candle & { source: 'history' | 'live' };
type Connection = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
type FeedStatus = 'connecting' | 'live' | 'stale' | 'offline' | 'reconnecting';
export type MarketSnapshot = {
  quote: Quote | null;
  points: PricePoint[];
  connection: Connection;
  connectedAt: number;
  historyError: boolean;
};

export const initialSnapshot = (): MarketSnapshot => ({
  quote: null, points: [],
  connection: 'connecting', connectedAt: 0, historyError: false,
});

export function positive(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/** Use the same unrounded best-bid / best-ask midpoint as the Bloxwap live chart. */
export function bookQuote(book: {
  coin: string; time: number; levels: [{ px: string }[], { px: string }[]];
}, now: number, previous: Quote | null, symbol: AssetSymbol = DEFAULT_ASSET.symbol): Quote | null {
  if (!Number.isFinite(now)) return null;
  if (!Array.isArray(book?.levels) || !Array.isArray(book.levels[0]) || !Array.isArray(book.levels[1])) return null;
  const bid = positive(book.levels[0][0]?.px);
  const ask = positive(book.levels[1][0]?.px);
  if (book.coin !== symbol || bid === null || ask === null || bid > ask) return null;
  if (!Number.isFinite(book.time) || book.time <= 0 || book.time > now + 5_000) return null;
  if (previous && book.time <= previous.time) return null;
  const price = bid + (ask - bid) / 2;
  if (!Number.isFinite(price)) return null;
  return { price, time: book.time, receivedAt: now };
}

export function toPoint(time: number, price: number, source: PricePoint['source']): PricePoint {
  return { time: Math.floor(time / 1_000), open: price, high: price, low: price, close: price, source };
}

/** One point per second; bounded storage even when the display runs for weeks. */
export function mergePoints(history: PricePoint[], live: PricePoint[], now: number): PricePoint[] {
  if (!Number.isFinite(now)) return [];
  const minTime = (now - HISTORY_MS) / 1_000;
  const maxTime = now / 1_000 + 5;
  const points = new Map<number, PricePoint>();
  const ingest = (list: PricePoint[]) => {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) {
      const point = list[i];
      if (!point || typeof point !== 'object' || !Number.isFinite(point.time) || point.time < minTime || point.time > maxTime || positive(point.close) === null) continue;
      const existing = points.get(point.time);
      if (existing?.source === 'live' && point.source === 'history') continue;
      points.set(point.time, point);
    }
  };
  ingest(history);
  ingest(live);
  const merged: PricePoint[] = [];
  let sorted = true;
  let previousTime = -Infinity;
  for (const point of points.values()) {
    if (point.time < previousTime) sorted = false;
    previousTime = point.time;
    merged.push(point);
  }
  if (!sorted) merged.sort((a, b) => a.time - b.time);
  return merged.length > MAX_POINTS ? merged.slice(-MAX_POINTS) : merged;
}

/** O(1) amortized tail update/append on an already-sorted series, with binary-insert fallback. */
export function appendPoint(points: PricePoint[], point: PricePoint, now: number): PricePoint[] {
  if (!Array.isArray(points)) return [];
  if (!Number.isFinite(now) || !point || typeof point !== 'object') return points;
  const minTime = (now - HISTORY_MS) / 1_000;
  const maxTime = now / 1_000 + 5;
  if (!Number.isFinite(point.time) || point.time < minTime || point.time > maxTime || positive(point.close) === null) {
    return points;
  }
  if (points.length > 0 && points[0].time < minTime) {
    let drop = 1;
    while (drop < points.length && points[drop].time < minTime) drop++;
    points.splice(0, drop);
  }
  const lastIndex = points.length - 1;
  if (lastIndex < 0 || point.time > points[lastIndex].time) {
    points.push(point);
  } else if (point.time === points[lastIndex].time) {
    if (!(points[lastIndex].source === 'live' && point.source === 'history')) points[lastIndex] = point;
  } else {
    let lo = 0;
    let hi = lastIndex;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (points[mid].time < point.time) lo = mid + 1;
      else hi = mid;
    }
    const existing = points[lo];
    if (existing.time === point.time) {
      if (!(existing.source === 'live' && point.source === 'history')) points[lo] = point;
    } else {
      points.splice(lo, 0, point);
    }
  }
  if (points.length > MAX_POINTS) points.splice(0, points.length - MAX_POINTS);
  return points;
}

export function candlePoints(candles: { t: number; T: number; c: string; s: string }[], now: number, symbol: AssetSymbol = DEFAULT_ASSET.symbol): PricePoint[] {
  if (!Array.isArray(candles) || !Number.isFinite(now)) return [];
  return candles.flatMap((candle) => {
    if (!candle || typeof candle !== 'object') return [];
    const close = positive(candle.c);
    // Only closed candles have a known closing time. Never date an unfinished candle into the future.
    if (candle.s !== symbol || close === null || !Number.isFinite(candle.t) || !Number.isFinite(candle.T) || candle.T > now || candle.T < candle.t) return [];
    return [toPoint(candle.T, close, 'history')];
  });
}

export function feedStatus(snapshot: MarketSnapshot, now: number, online: boolean): FeedStatus {
  if (!online) return 'offline';
  if (!snapshot || typeof snapshot !== 'object') return 'connecting';
  if (snapshot.connection === 'disconnected' || snapshot.connection === 'reconnecting') return 'reconnecting';
  if (snapshot.connection === 'connecting') return 'connecting';
  const quote = snapshot.quote;
  if (!quote) return 'connecting';
  if (
    !Number.isFinite(now)
    || !Number.isFinite(quote.price)
    || quote.price <= 0
    || !Number.isFinite(quote.time)
    || !Number.isFinite(quote.receivedAt)
    || !Number.isFinite(snapshot.connectedAt)
    || quote.receivedAt < snapshot.connectedAt
    || now - quote.time > STALE_MS
    || now - quote.receivedAt > STALE_MS
  ) return 'stale';
  return 'live';
}
