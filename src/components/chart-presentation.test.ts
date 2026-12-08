import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHART_ANIM_MS, EMIT_MS, WINDOW_MS } from '../bloxwap/chart-math';
import { advanceChartPresentation, buildChartPath, createChartFrameBuffer, createChartPresentation, formatUsd } from './chart-presentation';

test('rapid quotes retarget the shared tween without postponing its completion', () => {
  const state = createChartPresentation();
  const step = (price: number, time: number) => advanceChartPresentation(state, price, time, time, true, false);
  step(100, 0);
  step(100, 1_000);
  step(110, 1_001);
  step(120, 1_101);
  assert.equal(state.start, 1_001);
  assert.ok(state.value > 100 && state.value < 120);
  step(130, 1_201);
  assert.equal(state.start, 1_001);
  assert.ok(state.value > 100 && state.value < 130);
  step(130, 1_001 + CHART_ANIM_MS);
  assert.equal(state.value, 130);
});

test('the pill reads eased trail samples instead of jumping ahead to raw quotes', () => {
  const state = createChartPresentation();
  const step = (price: number, time: number) => advanceChartPresentation(state, price, time, time, true, false);
  assert.equal(step(100, 0), 100);
  step(100, 1_000);
  assert.equal(step(200, 1_001), 100);
  assert.equal(step(200, 1_100), 100);
  const readout = step(200, 1_000 + EMIT_MS);
  assert.ok(readout > 100 && readout < 200);
  assert.equal(readout, state.value);
  assert.equal(readout, state.ticks.at(-1)!.p);
  assert.ok(state.ticks.every((tick) => tick.p <= state.value));
  step(200, 1_301);
  assert.equal(step(200, 1_400), 200);
});

test('quiet markets sample regularly with bounded, strictly ordered display history', () => {
  const state = createChartPresentation();
  for (let time = 0; time <= WINDOW_MS * 3; time += EMIT_MS) {
    advanceChartPresentation(state, 100, time, time, true, false);
  }
  assert.ok(state.ticks.length <= WINDOW_MS / EMIT_MS + 2);
  assert.equal(state.ticks.at(-1)!.t, WINDOW_MS * 3);
  assert.ok(state.ticks.every((tick, i) => tick.p === 100 && (!i || tick.t > state.ticks[i - 1].t)));
});

test('disconnect freezes scrolling; resume snaps to the current mark', () => {
  const state = createChartPresentation();
  advanceChartPresentation(state, 100, 0, 5_000, true, false);
  advanceChartPresentation(state, 110, 1_000, 6_000, true, false);
  advanceChartPresentation(state, 110, 2_000, 4_900, false, false);
  assert.equal(state.time, 6_000);
  assert.equal(state.value, 110);
  state.value = NaN; // The visibility handler resets the tween.
  assert.equal(advanceChartPresentation(state, 120, 3_000, 8_000, true, false), 120);
  assert.equal(state.value, 120);
  assert.equal(state.time, 8_000);
});

test('reduced motion snaps without duplicate timestamps or a lingering animation', () => {
  const state = createChartPresentation();
  advanceChartPresentation(state, 100, 0, 1_000, true, true);
  assert.equal(advanceChartPresentation(state, 200, 10, 1_000, true, true), 200);
  assert.equal(state.value, 200);
  assert.deepEqual(state.ticks, [{ t: 1_000, p: 200 }]);
});

test('formatUsd caches formatters by precision and formats USD values', () => {
  assert.equal(formatUsd(67000.5), '$67,000.50');
  assert.equal(formatUsd(12.34), '$12.34');
  assert.equal(formatUsd(0.1234, 4), '$0.1234');
  assert.equal(formatUsd(0.5678, 4), '$0.5678');
});

test('buildChartPath binary-searches candles and samples, computes 1H spacing, and reuses tuple storage', () => {
  const buffer = createChartFrameBuffer();
  const baseParams = {
    start: 100_000, end: 160_000, trailEnd: 800, pxPerSecond: 10,
    shownPrice: 100, height: 600, tickPixels: 44, windowMinutes: 0,
  };

  // Empty inputs clear output and keep default spacing.
  assert.equal(buildChartPath(buffer, [], [], baseParams), 0.01);
  assert.deepEqual(buffer.points, []);

  // Candles strictly before sample start, with duplicate x skipped and windowMinutes = 60 expanding spacing.
  const candles = [
    { time: 90, close: 95 },
    { time: 100, close: 100 },
    { time: 110, close: 150 },
    { time: 120, close: 105 },
  ];
  const samples = [
    { t: 130_000, p: 102 },
    { t: 130_000, p: 103 }, // duplicate x skipped
    { t: 150_000, p: 101 },
  ];
  const wideSpacing = buildChartPath(buffer, candles, samples, { ...baseParams, windowMinutes: 60 });
  assert.ok(wideSpacing > 0.01);
  assert.equal(buffer.points.length, 6);
  const firstSlot = buffer.points[0];

  // Second call overlaps candles with samples (binary search split) and reuses pooled tuple slots.
  const overlapSamples = [{ t: 105_000, p: 100 }, { t: 150_000, p: 100 }];
  buildChartPath(buffer, candles, overlapSamples, { ...baseParams, start: 80_000, windowMinutes: 60 });
  assert.equal(buffer.points[0], firstSlot);
  assert.equal(buffer.points.length, 4);

  // Candles starting at or after sampleStartSec are ignored; start after all points retains last point.
  buildChartPath(buffer, [{ time: 200, close: 99 }], [{ t: 150_000, p: 100 }], { ...baseParams, start: 500_000 });
  assert.equal(buffer.points.length, 1);

  // Candles only (no samples) uses sampleStartSec = Infinity and walks all candles.
  buildChartPath(buffer, candles, [], { ...baseParams, start: 105_000 });
  assert.equal(buffer.points.length, 3);
});
