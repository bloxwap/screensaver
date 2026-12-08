import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { FLOW_PX_PER_SEC, TICK_PX, evalBezier, labelDecimalsFor, writeSmoothPath } from '../src/bloxwap/chart-math.ts';
import {
  advanceChartPresentation,
  buildChartPath,
  createChartFrameBuffer,
  createChartPresentation,
  formatUsd,
} from '../src/components/chart-presentation.ts';
import { appendPoint, mergePoints, toPoint } from '../src/market/model.ts';

const BUDGET_30FPS_US = 1_000_000 / 30;
const BUDGET_60FPS_US = 1_000_000 / 60;

function measure(name, fn, iterations, warmup = 30) {
  let sink = 0;
  for (let i = 0; i < warmup; i++) sink += Number(fn(i)) || 0;
  const start = performance.now();
  for (let i = 0; i < iterations; i++) sink += Number(fn(i)) || 0;
  const elapsedMs = performance.now() - start;
  const usPerOp = (elapsedMs * 1_000) / iterations;
  const opsPerSec = (iterations / elapsedMs) * 1_000;
  return { name, usPerOp, opsPerSec, sink };
}

function formatOps(ops) {
  return `${Math.round(ops).toLocaleString('en-US')} ops/s`;
}

function formatBytes(bytes) {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(2)} kB` : `${bytes} B`;
}

function walkFiles(directory) {
  const results = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else if (entry.isFile()) results.push(full);
  }
  return results;
}

const baseNow = 1_800_000_000_000;

console.log('@bloxwap/screensaver benchmark suite');
console.log(`Runtime: Node ${process.version} (${process.platform}/${process.arch})\n`);

console.log('1. Live Market Tick Ingestion (O(1) appendPoint vs full mergePoints)');
console.log('--------------------------------------------------------------------------------');
for (const size of [500, 1000, 3600, 5000]) {
  const stepMs = size > 3600 ? 700 : 1000;
  const seed = Array.from({ length: size }, (_, i) =>
    toPoint(baseNow - (size - i) * stepMs, 67_000 + Math.sin(i * 0.1) * 50, 'live'),
  );

  // Measure O(1) incremental live tick ingestion (appendPoint) at steady state.
  const liveSeries = mergePoints([], seed, baseNow);
  let liveTick = 0;
  const fastResult = measure(
    `appendPoint live tick (N=${size}, len=${liveSeries.length})`,
    () => {
      liveTick++;
      const now = baseNow + liveTick * 500;
      appendPoint(liveSeries, toPoint(now, 67_000 + (liveTick % 100) * 0.5, 'live'), now);
      return liveSeries.length;
    },
    size >= 3600 ? 5_000 : 20_000,
    200,
  );

  // Measure full rebuild/merge path on the same workload for direct comparison.
  let mergeSeries = mergePoints([], seed, baseNow);
  let mergeTick = 0;
  const fullResult = measure(
    `mergePoints full merge (N=${size}, len=${mergeSeries.length})`,
    () => {
      mergeTick++;
      const now = baseNow + mergeTick * 500;
      mergeSeries = mergePoints(mergeSeries, [toPoint(now, 67_000 + (mergeTick % 100) * 0.5, 'live')], now);
      return mergeSeries.length;
    },
    size >= 3600 ? 300 : 1_000,
    30,
  );

  const speedup = fullResult.usPerOp / fastResult.usPerOp;
  console.log(
    `${fastResult.name.padEnd(46)} ${fastResult.usPerOp.toFixed(3).padStart(9)} us/tick | ${formatOps(fastResult.opsPerSec).padStart(16)} (${speedup.toFixed(1)}x vs mergePoints)`,
  );
  console.log(
    `${fullResult.name.padEnd(46)} ${fullResult.usPerOp.toFixed(3).padStart(9)} us/tick | ${formatOps(fullResult.opsPerSec).padStart(16)}`,
  );
}

// Batch 5,000-point merge + out-of-order binary insert
const batch5000 = Array.from({ length: 5000 }, (_, i) =>
  toPoint(baseNow - (5000 - i) * 700, 67_000 + Math.sin(i * 0.1) * 50, 'live'),
);
const batchResult = measure('mergePoints batch ingestion (5,000 pts)', () => mergePoints([], batch5000, baseNow).length, 300, 30);
console.log(`${batchResult.name.padEnd(46)} ${batchResult.usPerOp.toFixed(3).padStart(9)} us/op   | ${formatOps(batchResult.opsPerSec).padStart(16)}`);

const oooSeries = mergePoints([], Array.from({ length: 3600 }, (_, i) => toPoint(baseNow - (3600 - i) * 1000, 67_000 + i * 0.01, 'live')), baseNow);
const oooResult = measure(
  'appendPoint out-of-order binary update (N=3600)',
  (i) => {
    const targetSec = oooSeries[1800].time * 1000;
    appendPoint(oooSeries, toPoint(targetSec, 67_050 + (i % 10), 'live'), baseNow);
    return oooSeries.length;
  },
  10_000,
  200,
);
console.log(`${oooResult.name.padEnd(46)} ${oooResult.usPerOp.toFixed(3).padStart(9)} us/op   | ${formatOps(oooResult.opsPerSec).padStart(16)}`);

console.log('\n2. Chart Geometry, Math & Price Formatting (vs 30fps = 33.33ms / 60fps = 16.67ms)');
console.log('--------------------------------------------------------------------------------');

const candles1H = Array.from({ length: 3600 }, (_, i) =>
  toPoint(baseNow - (3600 - i) * 1000, 67_000 + Math.sin(i * 0.05) * 200, 'history'),
);
const presentation = createChartPresentation();
for (let i = 0; i < 300; i++) {
  advanceChartPresentation(presentation, 67_000 + Math.sin(i * 0.1) * 50, i * 200, baseNow - (300 - i) * 200, true, false);
}
const frameBuffer = createChartFrameBuffer();
const noop = () => {};
const reusableSink = { moveTo: noop, lineTo: noop, cubicTo: noop };
const width = 1440;
const height = 900;
const markerWidth = 220;
const density = 1;
const EDGE = 18;

function runChartFrame(windowMinutes, iter) {
  const frameTime = 60_000 + iter * 33.33;
  const now = baseNow + iter * 33;
  advanceChartPresentation(presentation, 67_000 + Math.sin(iter * 0.1) * 20, frameTime, now, true, false);
  const shownPrice = presentation.value;
  const centerY = height / 2;
  const trailEnd = Math.max(EDGE + 40, width - 8 - markerWidth + 1);
  const end = presentation.time;
  const tickPixels = TICK_PX * density;
  const pxPerSecond = windowMinutes ? (trailEnd - EDGE) / (windowMinutes * 60) : FLOW_PX_PER_SEC * density;
  const start = end - ((trailEnd - EDGE) / pxPerSecond) * 1_000;
  const spacing = buildChartPath(frameBuffer, candles1H, presentation.ticks, {
    start, end, trailEnd, pxPerSecond, shownPrice, height, tickPixels, windowMinutes,
  });
  const anchor = Math.round(shownPrice / spacing) * spacing;
  const rows = Math.ceil(height / (2 * tickPixels)) + 1;
  const decimals = labelDecimalsFor(spacing, shownPrice);
  const invSpacing = tickPixels / spacing;
  let labelChars = 0;
  for (let i = -rows; i <= rows; i++) {
    const value = anchor + i * spacing;
    const y = centerY - (value - shownPrice) * invSpacing;
    if (Math.abs(y - centerY) > 40) labelChars += formatUsd(value, decimals).length;
  }
  writeSmoothPath(frameBuffer.points, reusableSink);
  return labelChars + frameBuffer.points.length;
}

const liveFrame = measure('Frame CPU: Live mode (3600 hist + 300 ticks)', (i) => runChartFrame(0, i), 2_000, 100);
const hourFrame = measure('Frame CPU: 1H mode (3600 hist + 300 ticks)', (i) => runChartFrame(60, i), 1_000, 50);
for (const r of [liveFrame, hourFrame]) {
  const pct30 = ((r.usPerOp / BUDGET_30FPS_US) * 100).toFixed(3);
  const pct60 = ((r.usPerOp / BUDGET_60FPS_US) * 100).toFixed(3);
  console.log(
    `${r.name.padEnd(46)} ${r.usPerOp.toFixed(2).padStart(9)} us/frame | ${formatOps(r.opsPerSec).padStart(14)} | 30fps: ${pct30}% | 60fps: ${pct60}%`,
  );
}

const fmtCached = measure('Price format 24 labels (cached formatUsd)', (i) => {
  let s = 0;
  for (let j = 0; j < 24; j++) s += formatUsd(67_000 + j * 6.7 + i * 0.01, 2).length;
  return s;
}, 5_000, 200);
const fmtUncached = measure('Price format 24 labels (raw toLocaleString)', (i) => {
  let s = 0;
  for (let j = 0; j < 24; j++) {
    s += (67_000 + j * 6.7 + i * 0.01).toLocaleString('en-US', {
      style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).length;
  }
  return s;
}, 500, 50);
console.log(
  `${fmtCached.name.padEnd(46)} ${fmtCached.usPerOp.toFixed(2).padStart(9)} us/frame | ${formatOps(fmtCached.opsPerSec).padStart(14)} (${(fmtUncached.usPerOp / fmtCached.usPerOp).toFixed(1)}x vs toLocaleString)`,
);
console.log(
  `${fmtUncached.name.padEnd(46)} ${fmtUncached.usPerOp.toFixed(2).padStart(9)} us/frame | ${formatOps(fmtUncached.opsPerSec).padStart(14)}`,
);

const bezierRes = measure('evalBezier (1,000 interior evaluations)', () => {
  let s = 0;
  for (let j = 1; j <= 1000; j++) s += evalBezier(j / 1001);
  return s;
}, 1_000, 100);
console.log(`${bezierRes.name.padEnd(46)} ${bezierRes.usPerOp.toFixed(2).padStart(9)} us/1k    | ${formatOps(bezierRes.opsPerSec).padStart(14)}`);

const spline300 = Array.from({ length: 300 }, (_, i) => [i * 4, 450 + Math.sin(i * 0.2) * 80]);
const splineRes = measure('writeSmoothPath (300 monotone cubic points)', () => {
  writeSmoothPath(spline300, reusableSink);
  return 300;
}, 5_000, 200);
console.log(`${splineRes.name.padEnd(46)} ${splineRes.usPerOp.toFixed(2).padStart(9)} us/op    | ${formatOps(splineRes.opsPerSec).padStart(14)}`);

console.log('\n3. Production Web Bundle Sizes (dist/)');
console.log('--------------------------------------------------------------------------------');
if (!existsSync('dist')) {
  console.log('dist/ not found — run `bun run build` first to measure production bundle sizes.');
} else {
  const files = walkFiles('dist')
    .filter((file) => ['.js', '.css', '.html'].includes(extname(file)))
    .sort();
  let appRaw = 0;
  let appGzip = 0;
  let appBrotli = 0;
  let allRaw = 0;
  let allGzip = 0;
  let allBrotli = 0;
  for (const file of files) {
    const rel = relative(process.cwd(), file);
    const data = readFileSync(file);
    const gz = gzipSync(data, { level: 9 }).length;
    const br = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
    allRaw += data.length;
    allGzip += gz;
    allBrotli += br;
    const isSw = rel === 'dist/sw.js' || /^dist\/workbox-/.test(rel);
    if (!isSw) {
      appRaw += data.length;
      appGzip += gz;
      appBrotli += br;
    }
    console.log(
      `${rel.padEnd(50)} ${formatBytes(data.length).padStart(10)} raw | ${formatBytes(gz).padStart(9)} gzip | ${formatBytes(br).padStart(9)} br`,
    );
  }
  console.log('--------------------------------------------------------------------------------');
  console.log(
    `${'App bundle (JS + CSS + HTML, excl. SW)'.padEnd(50)} ${formatBytes(appRaw).padStart(10)} raw | ${formatBytes(appGzip).padStart(9)} gzip | ${formatBytes(appBrotli).padStart(9)} br`,
  );
  console.log(
    `${'Total dist (incl. generated Workbox SW)'.padEnd(50)} ${formatBytes(allRaw).padStart(10)} raw | ${formatBytes(allGzip).padStart(9)} gzip | ${formatBytes(allBrotli).padStart(9)} br`,
  );
}
