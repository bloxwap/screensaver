import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_MS, MAX_POINTS, STALE_MS, appendPoint, bookQuote, candlePoints, feedStatus, initialSnapshot, mergePoints, positive, toPoint } from './model';
import { ASSETS, DEFAULT_ASSET, getAsset } from '../assets';

const now = 1_800_000_000_000;
const book = { coin: 'BTC', time: now, levels: [[{ px: '67000' }], [{ px: '67001' }]] as [{ px: string }[], { px: string }[]] };

test('catalog resolves only supported identities and cannot be changed by a consumer', () => {
  assert.deepEqual(ASSETS.map(({ symbol }) => symbol), ['BTC', 'SOL', 'ETH', 'HYPE']);
  for (const asset of ASSETS) {
    assert.equal(getAsset(` ${asset.symbol.toLowerCase()} `), asset);
    assert.equal(asset.tradeUrl, `https://bloxwap.app/trade/${asset.symbol}`);
    assert.equal(asset.icon, `brand/${asset.symbol}.svg`);
    assert.ok(Object.isFrozen(asset));
  }
  for (const input of [null, undefined, '', 'DOGE', '../../ETH', 'BTC&asset=SOL']) assert.equal(getAsset(input), DEFAULT_ASSET);
  assert.ok(Object.isFrozen(ASSETS));
});

test('all editions accept only their own market data without rounding low-priced quotes', () => {
  const prices = [67000, 150, 3500, 0.1234];
  for (const [index, asset] of ASSETS.entries()) {
    const bid = prices[index];
    const ask = bid + 0.0002;
    const frame = { ...book, coin: asset.symbol, levels: [[{ px: String(bid) }], [{ px: String(ask) }]] as typeof book.levels };
    assert.equal(bookQuote(frame, now, null, asset.symbol)?.price, (bid + ask) / 2);
    for (const other of ASSETS.filter(({ symbol }) => symbol !== asset.symbol)) {
      assert.equal(bookQuote({ ...frame, coin: other.symbol }, now, null, asset.symbol), null);
    }
    const history = ASSETS.map(({ symbol }, i) => ({ t: now - 120_000, T: now - 60_001, c: String(prices[i]), s: symbol }));
    assert.deepEqual(candlePoints(history, now, asset.symbol).map(({ close }) => close), [bid]);
  }
});

test('price is the unrounded midpoint; invalid, crossed, stale-order and future frames are rejected', () => {
  const quote = bookQuote(book, now, null)!;
  assert.equal(quote.price, 67000.5);
  assert.equal(bookQuote({ ...book, time: now - 1 }, now, quote), null);
  assert.equal(bookQuote(book, now, quote), null);
  assert.equal(bookQuote({ ...book, time: now + 60_000 }, now, null), null);
  assert.equal(bookQuote({ ...book, coin: 'ETH' }, now, null), null);
  for (const levels of [[[], []], [[{ px: 'NaN' }], [{ px: '2' }]], [[{ px: '3' }], [{ px: '2' }]], [[{ px: '0' }], [{ px: '2' }]]]) {
    assert.equal(bookQuote({ ...book, levels: levels as typeof book.levels }, now, null), null);
  }
  assert.equal(bookQuote({ ...book, levels: null as unknown as typeof book.levels }, now, null), null);
  assert.equal(bookQuote({ ...book, levels: [[{ px: '1e308' }], [{ px: '1e308' }]] }, now, null)?.price, 1e308);
});

test('slow history cannot roll back a live point, even when timestamps coincide', () => {
  const live = toPoint(now - 1_000, 67002, 'live');
  const history = toPoint(now - 1_000, 66900, 'history');
  assert.equal(mergePoints([history], [live], now)[0].close, 67002);
  assert.equal(mergePoints([live], [history], now)[0].close, 67002);
});

test('history uses closed candle timestamps in seconds and excludes future/unfinished candles', () => {
  const points = candlePoints([
    { t: now - 120_000, T: now - 60_001, c: '67000', s: 'BTC' },
    { t: now, T: now + 59_999, c: '67002', s: 'BTC' },
    { t: NaN, T: now - 1, c: '67002', s: 'BTC' },
    { t: now - 60_000, T: NaN, c: '67002', s: 'BTC' },
  ], now);
  assert.equal(points.length, 1);
  assert.equal(points[0].time, Math.floor((now - 60_001) / 1_000));
});

test('long sessions stay sorted, one point per second, and bounded to an hour', () => {
  const points = Array.from({ length: 10_000 }, (_, i) => toPoint(now - i * 500, 67_000 + i, 'live'));
  const merged = mergePoints([], points, now);
  assert.ok(merged.length <= MAX_POINTS);
  assert.equal(new Set(merged.map((p) => p.time)).size, merged.length);
  assert.ok(merged.every((p, i) => i === 0 || p.time > merged[i - 1].time));
  assert.ok(merged[0].time >= (now - 3_600_000) / 1_000);
});

test('an open socket alone never means live; stale server data and pre-reconnect quotes are marked stale', () => {
  const state = { ...initialSnapshot(), connection: 'connected' as const, connectedAt: now - 100 };
  assert.equal(feedStatus(state, now, true), 'connecting');
  assert.equal(feedStatus({ ...state, connection: 'connecting' }, now, true), 'connecting');
  assert.equal(feedStatus({ ...state, connection: 'reconnecting' }, now, true), 'reconnecting');
  assert.equal(feedStatus({ ...state, connection: 'disconnected' }, now, true), 'reconnecting');
  state.quote = { price: 67_000, time: now, receivedAt: now };
  assert.equal(feedStatus(state, now, true), 'live');
  assert.equal(feedStatus(state, now + STALE_MS + 1, true), 'stale');
  assert.equal(feedStatus(state, now, false), 'offline');
  state.quote = { price: 67_000, time: now - STALE_MS - 1, receivedAt: now };
  assert.equal(feedStatus(state, now, true), 'stale');
  state.quote = { price: 67_000, time: now, receivedAt: now - STALE_MS - 1 };
  assert.equal(feedStatus({ ...state, connectedAt: now - STALE_MS - 10 }, now, true), 'stale');
  state.quote = { price: 67_000, time: now - 200, receivedAt: now - 200 };
  assert.equal(feedStatus(state, now, true), 'stale');
});

test('positive rejects non-numeric, blank, and non-positive values', () => {
  assert.equal(positive(42.5), 42.5);
  assert.equal(positive('12.34'), 12.34);
  for (const bad of [null, undefined, {}, '', '   ', 'NaN', 0, -5, Number.POSITIVE_INFINITY]) {
    assert.equal(positive(bad), null);
  }
  assert.equal(bookQuote({ ...book, time: 0 }, now, null), null);
  assert.equal(bookQuote({ ...book, time: Number.NaN }, now, null), null);
});

test('mergePoints ignores invalid entries and keeps ascending arrays sorted without extra copying', () => {
  const validA = toPoint(now - 2_000, 100, 'history');
  const validB = toPoint(now - 1_000, 101, 'live');
  const invalid = [
    toPoint(now - HISTORY_MS - 10_000, 99, 'history'),
    toPoint(now + 10_000, 99, 'live'),
    { ...validA, time: Number.NaN },
    { ...validA, close: -1 },
  ];
  assert.deepEqual(mergePoints([validA, ...invalid], [validB], now), [validA, validB]);
  const dense = Array.from({ length: MAX_POINTS + 5 }, (_, i) => ({
    time: Math.floor(now / 1_000) - 3_500 + i * 0.5,
    open: 100, high: 100, low: 100, close: 100 + i, source: 'live' as const,
  }));
  const trimmed = mergePoints([], dense, now);
  assert.equal(trimmed.length, MAX_POINTS);
  assert.equal(trimmed[0].close, 105);
});

test('appendPoint updates/appends in O(1), handles out-of-order inserts, trims expiry, and bounds storage', () => {
  const series: ReturnType<typeof toPoint>[] = [];
  // Invalid inputs leave series unchanged.
  appendPoint(series, toPoint(now - HISTORY_MS - 5_000, 100, 'live'), now);
  appendPoint(series, toPoint(now + 10_000, 100, 'live'), now);
  appendPoint(series, { ...toPoint(now, 100, 'live'), time: Number.NaN }, now);
  appendPoint(series, { ...toPoint(now, 100, 'live'), close: 0 }, now);
  assert.equal(series.length, 0);

  // Append to empty and monotonically increasing tail.
  appendPoint(series, toPoint(now - 10_000, 100, 'history'), now);
  appendPoint(series, toPoint(now - 5_000, 102, 'history'), now);
  assert.deepEqual(series.map((p) => p.close), [100, 102]);

  // Same-second tail update: live overwrites history, history cannot overwrite live.
  appendPoint(series, toPoint(now - 5_000, 103, 'live'), now);
  assert.equal(series[1].close, 103);
  appendPoint(series, toPoint(now - 5_000, 99, 'history'), now);
  assert.equal(series[1].close, 103);

  // Out-of-order insert in middle and front via binary search (covers both lo and hi halves).
  appendPoint(series, toPoint(now - 7_000, 101, 'live'), now);
  appendPoint(series, toPoint(now - 12_000, 98, 'live'), now);
  assert.deepEqual(series.map((p) => p.close), [98, 100, 101, 103]);

  // Out-of-order duplicate timestamp: history cannot overwrite live, live overwrites history.
  appendPoint(series, toPoint(now - 7_000, 50, 'history'), now);
  assert.equal(series[2].close, 101);
  appendPoint(series, toPoint(now - 10_000, 100.5, 'live'), now);
  assert.equal(series[1].close, 100.5);

  // Expired head trimming removes multiple stale points when clock advances.
  const later = now + HISTORY_MS - 6_000;
  appendPoint(series, toPoint(later, 110, 'live'), later);
  assert.deepEqual(series.map((p) => p.close), [103, 110]);

  // Exceeding MAX_POINTS trims oldest entries from front.
  const crowded = Array.from({ length: MAX_POINTS }, (_, i) => ({
    time: Math.floor(now / 1_000) - MAX_POINTS + i,
    open: 100, high: 100, low: 100, close: 100 + i, source: 'live' as const,
  }));
  // Keep all points inside HISTORY_MS by advancing now to match newest + keeping within 1H window for tail.
  const boundNow = crowded[crowded.length - 1].time * 1_000 + 1_000;
  // Make head non-expired so MAX_POINTS cap is the branch that triggers.
  for (let i = 0; i < crowded.length; i++) crowded[i].time = Math.floor(boundNow / 1_000) - 3_500 + i * 0.5;
  appendPoint(crowded, { time: Math.floor(boundNow / 1_000), open: 1, high: 1, low: 1, close: 999, source: 'live' }, boundNow);
  assert.equal(crowded.length, MAX_POINTS);
  assert.equal(crowded[crowded.length - 1].close, 999);
});

test('non-finite timestamps fail closed and malformed runtime inputs never crash', () => {
  for (const nonString of [123, {}, [], true]) {
    assert.equal(getAsset(nonString as unknown as string), DEFAULT_ASSET);
  }

  const base = { ...initialSnapshot(), connection: 'connected' as const, connectedAt: now - 1_000, quote: { price: 67_000, time: now, receivedAt: now } };
  assert.equal(feedStatus(null as unknown as ReturnType<typeof initialSnapshot>, now, true), 'connecting');
  assert.equal(feedStatus(null as unknown as ReturnType<typeof initialSnapshot>, now, false), 'offline');
  assert.equal(feedStatus({ ...base, quote: { ...base.quote, price: Number.NaN } }, now, true), 'stale');
  assert.equal(feedStatus({ ...base, quote: { ...base.quote, price: 0 } }, now, true), 'stale');
  assert.equal(feedStatus({ ...base, quote: { ...base.quote, receivedAt: Number.NaN } }, now, true), 'stale');
  assert.equal(feedStatus({ ...base, quote: { ...base.quote, time: Number.NaN } }, now, true), 'stale');
  assert.equal(feedStatus({ ...base, connectedAt: Number.NaN }, now, true), 'stale');
  assert.equal(feedStatus({ ...base, connectedAt: 0, quote: { price: 67_000, time: 1, receivedAt: 1 } }, Number.NaN, true), 'stale');

  assert.equal(bookQuote(book, Number.NaN, null, 'BTC'), null);

  const ancient = toPoint(0, 100, 'live');
  assert.deepEqual(mergePoints([ancient], [], Number.NaN), []);
  assert.deepEqual(mergePoints([null as unknown as ReturnType<typeof toPoint>], [], now), []);
  const target: ReturnType<typeof toPoint>[] = [];
  assert.equal(appendPoint(target, ancient, Number.NaN).length, 0);
  assert.equal(appendPoint(target, null as unknown as ReturnType<typeof toPoint>, now).length, 0);
  assert.deepEqual(appendPoint(null as unknown as ReturnType<typeof toPoint>[], toPoint(now, 100, 'live'), now), []);

  assert.deepEqual(candlePoints(null as unknown as Parameters<typeof candlePoints>[0], now, 'BTC'), []);
  assert.deepEqual(candlePoints([{ t: now - 120_000, T: now - 60_000, c: '67000', s: 'BTC' }], Number.NaN, 'BTC'), []);
  const recovered = candlePoints([
    null as unknown as Parameters<typeof candlePoints>[0][number],
    { t: now - 120_000, T: now - 60_000, c: '67000', s: 'BTC' },
  ], now, 'BTC');
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].close, 67_000);
});
