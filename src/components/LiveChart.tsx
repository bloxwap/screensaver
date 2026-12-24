import { useEffect, useRef, useState } from 'react';
import NumberFlow from '@number-flow/react';
import { createChart, createSeriesRegistry, type Canvas2DLike, type Chart, type SeriesDrawFn } from '@bloxwap/chart';
import { FLOW_PX_PER_SEC, TICK_PX, labelDecimalsFor, writeSmoothPath, type SmoothPathSink } from '../bloxwap/chart-math';
import { advanceChartPresentation, buildChartPath, createChartFrameBuffer, createChartPresentation, formatUsd } from './chart-presentation';
import { BrandWordmark } from '../bloxwap/BrandWordmark';
import { DEFAULT_ASSET, type Asset } from '../assets';
import type { PricePoint, Quote } from '../market/model';

// Keep the trading screen's edge scale; reserve the measured width of the larger readout.
const EDGE = 18;
const USD_FORMAT = { style: 'currency', currency: 'USD' } as const;
const NUMBER_TIMING = { duration: 300, easing: 'ease-in-out' } as const;

export function LiveChart({ asset = DEFAULT_ASSET, points, quote, windowMinutes, live, now }: {
  asset?: Asset; points: PricePoint[]; quote: Quote | null; windowMinutes: number; live: boolean; now: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const markerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const syncedRef = useRef<{ points: PricePoint[] | null; length: number; firstTime: number; lastPoint: PricePoint | null }>({
    points: null, length: 0, firstTime: -1, lastPoint: null,
  });
  const [readoutPrice, setReadoutPrice] = useState<number | null>(null);
  const latest = useRef({ quote, windowMinutes, live, now });
  latest.current = { quote, windowMinutes, live, now };

  useEffect(() => {
    const canvas = canvasRef.current!;
    const host = canvas.parentElement!;
    const marker = markerRef.current!;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let width = host.clientWidth, height = host.clientHeight;
    let markerWidth = marker.getBoundingClientRect().width, markerHeight = marker.offsetHeight;
    let lastMarkerTop = NaN;
    let density = 1;
    const presentation = createChartPresentation();
    const frameBuffer = createChartFrameBuffer();
    let cachedGradientCtx: Canvas2DLike | null = null;
    let cachedGradientEnd = NaN;
    let cachedGradientLive = false;
    let cachedGradient: CanvasGradient | null = null;
    let cachedSinkCtx: Canvas2DLike | null = null;
    let cachedSink: SmoothPathSink | null = null;

    const draw: SeriesDrawFn = (ctx, candles) => {
      if (document.hidden || !(width > 0 && height > 0)) return;
      ctx.clearRect(0, 0, width, height);
      const { quote, windowMinutes, live, now } = latest.current;
      const price = quote?.price ?? candles.at(-1)?.close;
      if (price === undefined) return;
      const frameTime = performance.now();
      if (quote) {
        const sampledPrice = advanceChartPresentation(presentation, price, frameTime, live ? Date.now() : quote.time, live, motion.matches);
        setReadoutPrice(sampledPrice);
      }
      // Measure before any style write so the trail tip never lags behind NumberFlow width changes
      // (including reduced-motion snaps and delayed ResizeObserver notifications).
      markerWidth = marker.getBoundingClientRect().width;
      markerHeight = marker.offsetHeight;
      const shownPrice = quote ? presentation.value : price;
      if (!Number.isFinite(shownPrice)) return;
      const centerY = height / 2;
      const trailEnd = Math.max(EDGE + 40, width - 8 - markerWidth + 1);
      const end = quote ? presentation.time : now;
      const tickPixels = TICK_PX * density;
      if (!Number.isFinite(tickPixels) || tickPixels <= 0) return;
      const pxPerSecond = windowMinutes ? (trailEnd - EDGE) / (windowMinutes * 60) : FLOW_PX_PER_SEC * density;
      const start = end - (trailEnd - EDGE) / pxPerSecond * 1_000;
      const spacing = buildChartPath(frameBuffer, candles, presentation.ticks, {
        start, end, trailEnd, pxPerSecond, shownPrice, height, tickPixels, windowMinutes,
      });
      if (!Number.isFinite(spacing) || spacing <= 0) return;
      const yFor = (value: number) => centerY - (value - shownPrice) / spacing * tickPixels;
      const anchor = Math.round(shownPrice / spacing) * spacing;
      if (!Number.isFinite(anchor)) return;
      const rows = Math.min(500, Math.ceil(height / (2 * tickPixels)) + 1);
      const decimals = labelDecimalsFor(spacing, shownPrice);
      ctx.font = `${13 * density}px "Bloxwap Mono", monospace`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(161,161,161,0.35)';
      ctx.fillStyle = 'rgba(161,161,161,0.75)';
      ctx.beginPath();
      for (let i = -rows; i <= rows; i++) {
        const value = anchor + i * spacing;
        const y = yFor(value);
        ctx.moveTo(EDGE - 8, y); ctx.lineTo(EDGE, y);
        ctx.moveTo(width - EDGE, y); ctx.lineTo(width - EDGE + 8, y);
        if (Math.abs(y - centerY) > markerHeight / 2 + 12) ctx.fillText(formatUsd(value, decimals), width - 32, y);
      }
      ctx.stroke();
      const tipY = yFor(shownPrice);
      if (tipY !== lastMarkerTop) {
        lastMarkerTop = tipY;
        marker.style.top = `${tipY}px`;
      }
      const distinct = frameBuffer.points;
      if (!distinct.length) return;
      ctx.save();
      ctx.beginPath(); ctx.rect(EDGE, 0, trailEnd - EDGE, height); ctx.clip();
      // This renderer is installed on our browser canvas; the SDK's portable context
      // interface omits gradients used by the web trading screen.
      if (cachedGradientCtx !== ctx || cachedGradientEnd !== trailEnd || cachedGradientLive !== live || !cachedGradient) {
        const gradient = (ctx as CanvasRenderingContext2D).createLinearGradient(EDGE, 0, trailEnd, 0);
        const rgb = live ? '0,255,63' : '161,161,161';
        gradient.addColorStop(0, `rgba(${rgb},0)`);
        gradient.addColorStop(1, `rgba(${rgb},1)`);
        cachedGradientCtx = ctx;
        cachedGradientEnd = trailEnd;
        cachedGradientLive = live;
        cachedGradient = gradient;
      }
      ctx.strokeStyle = cachedGradient;
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      if (cachedSinkCtx !== ctx || !cachedSink) {
        cachedSinkCtx = ctx;
        cachedSink = {
          moveTo: (x, y) => ctx.moveTo(x, y),
          lineTo: (x, y) => ctx.lineTo(x, y),
          cubicTo: (a, b, c, d, x, y) => ctx.bezierCurveTo(a, b, c, d, x, y),
        };
      }
      writeSmoothPath(distinct, cachedSink);
      if (quote) {
        const [x, y] = distinct[distinct.length - 1];
        const dx = Math.max(0, trailEnd - x);
        ctx.bezierCurveTo(x + dx / 3, y, trailEnd - dx / 3, tipY, trailEnd, tipY);
      }
      ctx.stroke();
      ctx.restore();
    };
    const chart = createChart({
      container: canvas, preset: 'bloxwapDark', crosshairCache: false,
      registries: { series: createSeriesRegistry().register('altimeter', draw) },
      config: {
        series: { type: 'altimeter' },
        theme: { background: 'transparent', monoFamily: 'Bloxwap Mono, monospace' },
        priceAxis: { visible: false, labels: { lastPrice: false, highLow: false, indicator: false, countdown: false }, lines: { lastPrice: false, previousClose: false, highLow: false } },
        timeAxis: { visible: false }, grid: { visible: false }, crosshair: { visible: false },
        statusLine: { visible: false }, watermark: { visible: false },
      },
    });
    chartRef.current = chart;
    syncedRef.current = { points: null, length: 0, firstTime: -1, lastPoint: null };
    const syncMarkerSize = (entry?: ResizeObserverEntry) => {
      const box = entry?.borderBoxSize?.[0];
      const nextWidth = box ? box.inlineSize : marker.getBoundingClientRect().width;
      const nextHeight = box ? box.blockSize : marker.offsetHeight;
      if (nextWidth !== markerWidth || nextHeight !== markerHeight) {
        markerWidth = nextWidth;
        markerHeight = nextHeight;
        return true;
      }
      return false;
    };
    const resizeHost = () => {
      width = host.clientWidth; height = host.clientHeight;
      syncMarkerSize();
      const parsedDensity = Number(getComputedStyle(host).getPropertyValue('--chart-scale'));
      density = Number.isFinite(parsedDensity) && parsedDensity > 0 ? Math.min(4, Math.max(0.25, parsedDensity)) : 1;
      chart.resize(width, height, Math.min(window.devicePixelRatio || 1, 2));
    };
    const observer = new ResizeObserver((entries) => {
      let hostChanged = false;
      let markerChanged = false;
      for (const entry of entries) {
        if (entry.target === host) hostChanged = true;
        else if (entry.target === marker && syncMarkerSize(entry)) markerChanged = true;
      }
      if (hostChanged) resizeHost();
      else if (markerChanged) chart.render();
    });
    observer.observe(host);
    observer.observe(marker);
    resizeHost();
    let frame = 0, lastFrame = 0;
    const stopLoop = () => {
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
    };
    const animate = (time: number) => {
      if (document.hidden || motion.matches) { frame = 0; return; }
      // Continuous flow is capped at 30fps; hidden or reduced-motion views stay idle.
      if (time - lastFrame >= 1_000 / 30) {
        chart.render(); lastFrame = time;
      }
      frame = requestAnimationFrame(animate);
    };
    const startLoop = () => {
      if (!frame && !document.hidden && !motion.matches) frame = requestAnimationFrame(animate);
    };
    startLoop();
    const resetAnimation = () => {
      presentation.value = NaN;
      if (document.hidden || motion.matches) stopLoop();
      else startLoop();
      if (!document.hidden) chart.render();
    };
    document.addEventListener('visibilitychange', resetAnimation);
    motion.addEventListener('change', resetAnimation);
    void document.fonts.ready.then(() => {
      if (chartRef.current === chart) {
        syncMarkerSize();
        chart.render();
      }
    });
    return () => {
      stopLoop(); observer.disconnect();
      document.removeEventListener('visibilitychange', resetAnimation);
      motion.removeEventListener('change', resetAnimation);
      chartRef.current = null; chart.destroy();
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const synced = syncedRef.current;
    const len = points.length;
    const firstTime = len > 0 ? points[0].time : -1;
    const lastPoint = len > 0 ? points[len - 1] : null;
    if (
      synced.points === points
      && len > 0
      && synced.length > 0
      && firstTime === synced.firstTime
      && (len === synced.length || len === synced.length + 1)
      && lastPoint !== synced.lastPoint
    ) {
      chart.appendData(lastPoint!);
    } else if (synced.points !== points || len !== synced.length || firstTime !== synced.firstTime) {
      chart.setData(points);
    } else {
      chart.render();
    }
    syncedRef.current = { points, length: len, firstTime, lastPoint };
  }, [points, quote, windowMinutes, live, now]);
  const summary = quote
    ? `${asset.name} ${formatUsd(quote.price)}. ${live ? 'Live Hyperliquid bid/ask midpoint.' : 'Last observed price; feed is not live.'}`
    : `Waiting for a live ${asset.name} price. The trail shows available price observations.`;
  return <section className="chart-region" aria-label={`${asset.name} price chart, ${windowMinutes ? `last ${windowMinutes} minutes` : 'live view'}`} aria-describedby="chart-summary">
    <p id="chart-summary" className="sr-only">{summary}</p>
    <div className="brand-watermark"><BrandWordmark capHeight={36} letters="currentColor" x="currentColor" /></div>
    <div className="chart-plot"><canvas ref={canvasRef} aria-label={`${asset.name} price trail and altitude scale`} role="img" /></div>
    <div ref={markerRef} className="current-marker" data-testid="price" role="img" aria-label={quote ? `${asset.name} ${quote.price.toFixed(2)} US dollars` : `Waiting for ${asset.name} price`}>
      <span aria-hidden="true">{quote ? <NumberFlow value={readoutPrice ?? quote.price} locales="en-US" format={USD_FORMAT} transformTiming={NUMBER_TIMING} /> : '—'}</span>
    </div>
    {!points.length && <span className="chart-empty">Waiting for market data</span>}
  </section>;
}
