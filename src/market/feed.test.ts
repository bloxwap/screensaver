import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { InfoClient } from '@bloxwap/hyperliquid/api/info/client';
import type { SubscriptionClient } from '@bloxwap/hyperliquid/api/subscription/client';
import type { WebSocketTransport } from '@bloxwap/hyperliquid/transport/websocket';
import { ASSETS, getAsset } from '../assets';
import { startMarketFeed, type FeedServices } from './feed';
import type { MarketSnapshot } from './model';

type Candles = Awaited<ReturnType<InfoClient['candleSnapshot']>>;
type BookListener = Parameters<SubscriptionClient['l2Book']>[1];

function browserGlobals() {
  const descriptors = new Map(['window', 'document', 'navigator'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' }) });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  return () => {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  };
}

function fixture() {
  const events = new EventTarget();
  let closes = 0;
  let bookListener: BookListener;
  let resolveHistory: (candles: Candles) => void;
  let signal: AbortSignal | undefined;
  const requested: string[] = [];
  const transport = { events, close: () => { closes++; } } as unknown as WebSocketTransport;
  const services: FeedServices = {
    info: { candleSnapshot: (parameters, options) => {
      requested.push(`history:${parameters.coin}`);
      signal = options instanceof AbortSignal ? options : options?.signal;
      return new Promise<Candles>((resolve) => { resolveHistory = resolve; });
    } },
    createTransport: () => transport,
    createSubscriptions: () => ({
      l2Book: async (parameters, listener) => {
        requested.push(`book:${parameters.coin}`);
        bookListener = listener;
        return {} as Awaited<ReturnType<SubscriptionClient['l2Book']>>;
      },
    }),
  };
  return {
    services, requested,
    get closes() { return closes; },
    get signal() { return signal; },
    connected() { events.dispatchEvent(new CustomEvent('connectionstatechange', { detail: 'connected' })); },
    book(coin: string, price: number, time = Date.now()) {
      bookListener({ coin, time, levels: [[{ px: String(price - 0.01), sz: '1', n: 1 }], [{ px: String(price + 0.01), sz: '1', n: 1 }]] });
    },
    history(candles: Candles) { resolveHistory(candles); },
  };
}

test('every edition subscribes to its selected market and ignores mismatched book events', async (t) => {
  const restore = browserGlobals();
  const stops: (() => void)[] = [];
  t.after(() => { stops.forEach((stop) => stop()); restore(); });
  for (const asset of ASSETS) {
    const fake = fixture();
    const snapshots: MarketSnapshot[] = [];
    const stop = startMarketFeed((snapshot) => snapshots.push(snapshot), asset, fake.services);
    stops.push(stop);
    fake.connected();
    assert.deepEqual(fake.requested, [`book:${asset.symbol}`, `history:${asset.symbol}`]);
    fake.book(asset.symbol, 123.45);
    assert.equal(snapshots.at(-1)?.quote?.price, 123.45);
    const count = snapshots.length;
    fake.book(asset.symbol === 'BTC' ? 'SOL' : 'BTC', 67000);
    assert.equal(snapshots.length, count);
    stop();
    assert.ok(fake.signal?.aborted);
  }
});

test('disposing one edition aborts history and prevents late data from contaminating its replacement', async (t) => {
  const restore = browserGlobals();
  const stops: (() => void)[] = [];
  t.after(() => { stops.forEach((stop) => stop()); restore(); });
  const old = fixture();
  const next = fixture();
  const oldSnapshots: MarketSnapshot[] = [];
  const nextSnapshots: MarketSnapshot[] = [];
  const stopOld = startMarketFeed((snapshot) => oldSnapshots.push(snapshot), getAsset('BTC'), old.services);
  stops.push(stopOld);
  old.connected();
  old.book('BTC', 67000);
  stopOld();
  stopOld(); // Idempotent second stop.
  const oldCount = oldSnapshots.length;
  const stopNext = startMarketFeed((snapshot) => nextSnapshots.push(snapshot), getAsset('HYPE'), next.services);
  stops.push(stopNext);
  next.connected();
  assert.equal(nextSnapshots.at(-1)?.quote, null);
  assert.deepEqual(nextSnapshots.at(-1)?.points, []);
  old.book('BTC', 68000, Date.now() + 1);
  const now = Date.now();
  old.history([{ t: now - 120000, T: now - 60001, s: 'BTC', i: '1m', o: '67000', h: '67001', l: '66999', c: '67000', v: '1', n: 1 }]);
  await Promise.resolve();
  assert.equal(oldSnapshots.length, oldCount);
  assert.ok(old.signal?.aborted);
  assert.equal(old.closes, 1);
  assert.equal(nextSnapshots.at(-1)?.quote, null);
  next.book('HYPE', 38.42);
  assert.equal(nextSnapshots.at(-1)?.quote?.price, 38.42);
  stopNext();
  const nextCount = nextSnapshots.length;
  window.dispatchEvent(new Event('online'));
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(nextSnapshots.length, nextCount);
});

test('feed handles history success/failure, disconnect retries, subscription rejections, stale transports, and watchdog recovery', async (t) => {
  const restore = browserGlobals();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  const stops: (() => void)[] = [];
  t.after(() => { stops.forEach((stop) => stop()); restore(); });

  type TransportEntry = {
    events: EventTarget;
    closes: number;
    rejectBook?: (error: Error) => void;
    bookListener?: BookListener;
  };
  const transports: TransportEntry[] = [];
  let historyCalls: { resolve: (candles: Candles) => void; reject: (error: Error) => void }[] = [];

  const services: FeedServices = {
    info: {
      candleSnapshot: () => new Promise<Candles>((resolve, reject) => {
        historyCalls.push({ resolve, reject });
      }),
    },
    createTransport: () => {
      const entry: TransportEntry = { events: new EventTarget(), closes: 0 };
      transports.push(entry);
      return { events: entry.events, close: () => { entry.closes++; } } as unknown as WebSocketTransport;
    },
    createSubscriptions: (ws) => {
      const entry = transports.find((item) => item.events === ws.events)!;
      return {
        l2Book: (_params, listener) => {
          entry.bookListener = listener;
          return new Promise((_resolve, reject) => { entry.rejectBook = reject; });
        },
      };
    },
  };

  const snapshots: MarketSnapshot[] = [];
  const stop = startMarketFeed((snapshot) => snapshots.push(snapshot), getAsset('BTC'), services);
  stops.push(stop);

  // History resolves cleanly while active and preserves live points.
  assert.equal(historyCalls.length, 1);
  transports[0].bookListener!({ coin: 'BTC', time: Date.now(), levels: [[{ px: '67000' }], [{ px: '67002' }]] } as Parameters<BookListener>[0]);
  historyCalls[0].resolve([{ t: Date.now() - 120_000, T: Date.now() - 60_001, s: 'BTC', i: '1m', o: '66900', h: '67000', l: '66800', c: '66950', v: '1', n: 1 }]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(snapshots.at(-1)?.historyError, false);
  assert.equal(snapshots.at(-1)?.points.length, 2);

  // Connected triggers a new history fetch; rejecting sets historyError = true.
  transports[0].events.dispatchEvent(new CustomEvent('connectionstatechange', { detail: 'connected' }));
  assert.equal(historyCalls.length, 2);
  historyCalls[1].reject(new Error('network down'));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(snapshots.at(-1)?.historyError, true);

  // Disconnected schedules a 5s retry reconnect; previous transport is closed and ignored.
  transports[0].events.dispatchEvent(new CustomEvent('connectionstatechange', { detail: 'disconnected' }));
  t.mock.timers.tick(5_000);
  assert.equal(transports.length, 2);
  assert.equal(transports[0].closes, 1);
  assert.equal(snapshots.at(-1)?.connection, 'reconnecting');

  // Late events and rejections from the replaced transport are ignored.
  const beforeStale = snapshots.length;
  transports[0].events.dispatchEvent(new CustomEvent('connectionstatechange', { detail: 'connected' }));
  transports[0].bookListener!({ coin: 'BTC', time: Date.now() + 1_000, levels: [[{ px: '100' }], [{ px: '102' }]] } as Parameters<BookListener>[0]);
  transports[0].rejectBook!(new Error('stale book'));
  await Promise.resolve();
  assert.equal(snapshots.length, beforeStale);

  // Active l2Book rejection sets reconnecting and retries after 5s.
  transports[1].rejectBook!(new Error('book failed'));
  await Promise.resolve();
  assert.equal(snapshots.at(-1)?.connection, 'reconnecting');
  t.mock.timers.tick(5_000);
  assert.equal(transports.length, 3);

  // Hidden document suppresses emit and recover; offline suppresses recover.
  const beforeHidden = snapshots.length;
  (document as unknown as { hidden: boolean; visibilityState: string }).hidden = true;
  (document as unknown as { visibilityState: string }).visibilityState = 'hidden';
  window.dispatchEvent(new Event('online'));
  assert.equal(snapshots.length, beforeHidden);
  (document as unknown as { visibilityState: string }).visibilityState = 'visible';
  (navigator as unknown as { onLine: boolean }).onLine = false;
  window.dispatchEvent(new Event('online'));
  assert.equal(snapshots.length, beforeHidden);
  (navigator as unknown as { onLine: boolean }).onLine = true;
  // Document hidden while visibilityState visible exercises emit's !document.hidden branch.
  window.dispatchEvent(new Event('online'));
  assert.equal(snapshots.length, beforeHidden);
  (document as unknown as { hidden: boolean }).hidden = false;

  // Watchdog recovery after >30s reconnects stale stream and retries failed history.
  const transportsBefore = transports.length;
  const historyBefore = historyCalls.length;
  t.mock.timers.tick(35_000);
  assert.ok(transports.length > transportsBefore);
  assert.ok(historyCalls.length > historyBefore);

  // Rejecting in-flight history after stop does not emit.
  const countBeforeStop = snapshots.length;
  stop();
  historyCalls.at(-1)!.reject(new Error('aborted'));
  await Promise.resolve();
  assert.equal(snapshots.length, countBeforeStop);
});

test('re-entrant stop during watchdog publish aborts subsequent reconnect and history retry', async (t) => {
  const restore = browserGlobals();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  t.after(restore);

  let historyReject: ((error: Error) => void) | undefined;
  let connects = 0;
  let histories = 0;
  const services: FeedServices = {
    info: {
      candleSnapshot: () => {
        histories++;
        return new Promise<Candles>((_resolve, reject) => { historyReject = reject; });
      },
    },
    createTransport: () => {
      connects++;
      return { events: new EventTarget(), close: () => {} } as unknown as WebSocketTransport;
    },
    createSubscriptions: () => ({
      l2Book: () => new Promise(() => {}),
    }),
  };

  let stopFeed = () => {};
  let stopOnNext = false;
  stopFeed = startMarketFeed(() => {
    if (stopOnNext) stopFeed();
  }, getAsset('BTC'), services);

  historyReject!(new Error('fail'));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(connects, 1);
  assert.equal(histories, 1);

  // Advance clock past 30s without firing timers yet, then trigger recover with re-entrant stop.
  t.mock.timers.setTime(Date.now() + 35_000);
  stopOnNext = true;
  window.dispatchEvent(new Event('online'));
  assert.equal(connects, 1);
  assert.equal(histories, 1);
});

test('default Hyperliquid transports and standalone method wrappers initialize without network access', async (t) => {
  const restore = browserGlobals();
  const prevFetch = globalThis.fetch;
  const prevWebSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  let fetchCalled = 0;
  let wsConstructed = 0;
  let wsClosed = 0;
  let resolveFetch!: () => void;
  const fetchStarted = new Promise<void>((resolve) => { resolveFetch = resolve; });
  let resolveHistory!: () => void;
  const historyEmitted = new Promise<void>((resolve) => { resolveHistory = resolve; });
  let stop = () => {};
  globalThis.fetch = (async () => {
    fetchCalled++;
    resolveFetch();
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  class FakeWebSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = FakeWebSocket.CONNECTING;
    url: string;
    constructor(url: string | URL) {
      super();
      this.url = String(url);
      wsConstructed++;
    }
    send() {}
    close() {
      wsClosed++;
      this.readyState = FakeWebSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
    }
  }
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, writable: true, value: FakeWebSocket });
  t.after(() => {
    stop();
    globalThis.fetch = prevFetch;
    if (prevWebSocket) Object.defineProperty(globalThis, 'WebSocket', prevWebSocket);
    else Reflect.deleteProperty(globalThis, 'WebSocket');
    restore();
  });

  const snapshots: MarketSnapshot[] = [];
  stop = startMarketFeed((snapshot) => {
    snapshots.push(snapshot);
    if (snapshots.length >= 2) resolveHistory();
  });
  await fetchStarted;
  await historyEmitted;
  stop();
  assert.equal(wsConstructed, 1);
  assert.ok(wsClosed >= 1);
  assert.equal(fetchCalled, 1);
  assert.ok(snapshots.length >= 2);
});

test('repeated disconnects do not leak retry timers and malformed payloads or nullish assets do not crash', (t) => {
  const restore = browserGlobals();
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const pending = new Map<number, () => void>();
  let nextId = 1;
  (globalThis as unknown as { setTimeout: (cb: () => void) => number }).setTimeout = (cb: () => void) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  };
  (globalThis as unknown as { clearTimeout: (id: number) => void }).clearTimeout = (id: number) => {
    pending.delete(id);
  };
  let stop = () => {};
  t.after(() => {
    stop();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    restore();
  });

  const events = new EventTarget();
  let bookListener: BookListener | undefined;
  stop = startMarketFeed(() => {}, null as unknown as Parameters<typeof startMarketFeed>[1], {
    info: { candleSnapshot: () => new Promise(() => {}) },
    createTransport: () => ({ events, close: () => {} } as unknown as WebSocketTransport),
    createSubscriptions: () => ({
      l2Book: (_params, listener) => { bookListener = listener; return new Promise(() => {}); },
    }),
  });

  assert.doesNotThrow(() => bookListener!(null as unknown as Parameters<BookListener>[0]));

  events.dispatchEvent(new CustomEvent('connectionstatechange', { detail: 'disconnected' }));
  events.dispatchEvent(new CustomEvent('connectionstatechange', { detail: 'disconnected' }));
  events.dispatchEvent(new CustomEvent('connectionstatechange', { detail: 'disconnected' }));
  assert.equal(pending.size, 1);

  // Reconnecting cancels the pending disconnect retry timer.
  events.dispatchEvent(new CustomEvent('connectionstatechange', { detail: 'connected' }));
  assert.equal(pending.size, 0);

  events.dispatchEvent(new CustomEvent('connectionstatechange', { detail: 'disconnected' }));
  assert.equal(pending.size, 1);
  stop();
  assert.equal(pending.size, 0);
});
