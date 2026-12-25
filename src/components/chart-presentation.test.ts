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

test('formatUsd clamps invalid and fractional decimal precision without throwing', () => {
  assert.equal(formatUsd(100, -1), '$100');
  assert.equal(formatUsd(100, 101), '$100.00000000000000000000');
  assert.equal(formatUsd(100, Number.NaN), '$100.00');
  assert.equal(formatUsd(100, Number.POSITIVE_INFINITY), '$100.00');
  assert.equal(formatUsd(100, Number.NEGATIVE_INFINITY), '$100.00');
  assert.equal(formatUsd(12.3456, 2.9), '$12.35');
});

test('buildChartPath keeps finite spacing and coordinates on degenerate dimensions, overflow ranges, and subnormal prices', () => {
  const buffer = createChartFrameBuffer();
  const candles = [{ time: 1_799_999_900, close: 67_000 }, { time: 1_799_999_960, close: 67_050 }];
  const samples = [{ t: 1_800_000_000_000, p: 67_020 }];

  for (const badParams of [
    { height: 0, tickPixels: 44, windowMinutes: 5 },
    { height: -10, tickPixels: 44, windowMinutes: 60 },
    { height: 600, tickPixels: 0, windowMinutes: 5 },
  ]) {
    const spacing = buildChartPath(buffer, candles, samples, {
      start: 1_799_999_700_000, end: 1_800_000_000_000, trailEnd: 800, pxPerSecond: 2.6, shownPrice: 67_020,
      ...badParams,
    });
    assert.ok(Number.isFinite(spacing) && spacing > 0);
    assert.ok(Number.isFinite(Math.round(67_020 / spacing) * spacing));
    for (const [x, y] of buffer.points) assert.ok(Number.isFinite(x) && Number.isFinite(y));
  }

  const overflowSpacing = buildChartPath(
    buffer,
    [{ time: 1_799_999_900, close: 1e308 }],
    [{ t: 1_800_000_000_000, p: 1 }],
    { start: 1_799_999_700_000, end: 1_800_000_000_000, trailEnd: 800, pxPerSecond: 2.6, shownPrice: 1, height: 600, tickPixels: 44, windowMinutes: 60 },
  );
  assert.ok(Number.isFinite(overflowSpacing) && overflowSpacing > 0);

  const subnormalSpacing = buildChartPath(
    buffer,
    [],
    [{ t: 1_800_000_000_000, p: Number.MIN_VALUE }],
    { start: 1_799_999_940_000, end: 1_800_000_000_000, trailEnd: 800, pxPerSecond: 50, shownPrice: Number.MIN_VALUE, height: 600, tickPixels: 44, windowMinutes: 0 },
  );
  assert.ok(Number.isFinite(subnormalSpacing) && subnormalSpacing > 0);
  assert.deepEqual(buffer.points, [[800, 300]]);

  // Extreme delta * invSpacing overflow stays finite instead of emitting ±Infinity.
  buildChartPath(
    buffer,
    [{ time: 1_799_999_950, close: 1e200 }],
    [{ t: 1_800_000_000_000, p: 1e-160 }],
    { start: 1_799_999_940_000, end: 1_800_000_000_000, trailEnd: 800, pxPerSecond: 50, shownPrice: 1e-160, height: 600, tickPixels: 44, windowMinutes: 0 },
  );
  assert.equal(buffer.points.length, 2);
  for (const [x, y] of buffer.points) assert.ok(Number.isFinite(x) && Number.isFinite(y));

  // Non-finite candle prices or chart dimensions are skipped instead of plotting synthetic 1e100 spikes.
  buildChartPath(
    buffer,
    [{ time: 1_800_000_000, close: Number.NaN }, { time: 1_800_000_005, close: Number.POSITIVE_INFINITY }],
    [],
    { start: 1_799_999_900_000, end: 1_800_000_010_000, trailEnd: 800, pxPerSecond: 50, shownPrice: 67_000, height: 600, tickPixels: 44, windowMinutes: 0 },
  );
  assert.equal(buffer.points.length, 0);

  buildChartPath(
    buffer,
    [{ time: 1_800_000_000, close: 67_000 }],
    [],
    { start: 1_799_999_900_000, end: 1_800_000_010_000, trailEnd: 800, pxPerSecond: 50, shownPrice: Number.NaN, height: 600, tickPixels: 44, windowMinutes: 0 },
  );
  assert.equal(buffer.points.length, 0);
});

test('advanceChartPresentation rejects non-finite prices, survives non-finite frameTimes, and never leaks ticks on NaN time', () => {
  const s1 = createChartPresentation();
  assert.equal(advanceChartPresentation(s1, 67_000, Number.POSITIVE_INFINITY, 1_800_000_000_000, true, false), 67_000);
  assert.equal(s1.value, 67_000);
  assert.equal(advanceChartPresentation(s1, Number.NaN, 100, 1_800_000_000_100, true, false), 67_000);
  assert.equal(s1.value, 67_000);

  const s2 = createChartPresentation();
  assert.equal(advanceChartPresentation(s2, 67_000, Number.NaN, 1_800_000_000_000, true, false), 67_000);
  assert.equal(s2.value, 67_000);

  const s3 = createChartPresentation();
  for (let i = 0; i < 500; i++) {
    assert.equal(advanceChartPresentation(s3, 67_000, i * EMIT_MS, Number.NaN, true, false), 67_000);
  }
  assert.equal(s3.ticks.length, 0);
});
