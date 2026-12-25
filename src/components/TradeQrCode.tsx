import { createElement, useMemo } from 'react';
import { DEFAULT_ASSET, getAsset, type Asset, type AssetSymbol } from '../assets';

const QR_SIZE = 29;
const QR_MARGIN = 2;
const QR_VIEWBOX = QR_SIZE + QR_MARGIN * 2;

// Bit-packed 29x29 Q-level QR matrices for the four fixed trade URLs in config/assets.json.
// Verified byte-for-byte against qrcode.react's QRCodeSVG in TradeQrCode.test.ts.
const QR_MATRICES = new Map<AssetSymbol, string>([
  ['BTC', 'fyLIP2hHC3bBB92uA6nbVad0g5yG4F9V9QeIbAB6IWGrocmwNZGYk4Xkz6lmFYdAIIO6WaW7hGjJ+1+XFmoGxiEsuSTel8T0N/63fwCSL86fLVYJOuoYXbf6oSuCEHVp0/agn7D7p547AA=='],
  ['SOL', 'f53GPyidC3ZNYt2uuKbblb10g/SZ4F9V9QdI+QDWwEhf0j1PxssScEh3eQRMty04kurhugw0b7QVBG9b9VJxeEynNY50h6Ev0U45nwAuMPJfzlYPgobIXR3wq0tYpnTlMM6gZE/0R6a1AQ=='],
  ['ETH', 'f53DPyiMC3ZtAN2u/KbbtZ10g7id4F9V9Qdo2ADWpljfUz1PxusWcEhzeURMty06luohugQ1/4QXBFR79VJFckyHVY50BaEv0c45nwAuMPJf3lYPoofIXVvwq0tYpnSlMM6gZE/0R6a1AQ=='],
  ['HYPE', 'f/HCP+i+CXYFRd2u1qLbtbp0g0CX4F9V9QeY+gDW0FifFpZPoqUX8IvpefTPqi00QO5hfRo1h7kSBE4X8NKUXEwnDYh0WVYv3c4xnwCCNPLfWlYPgrbIXQX1q0tzpnQtN86gr0/0x6+1AQ=='],
]);

function decodeQrPath(encoded: string): string {
  const binary = atob(encoded);
  const ops: string[] = [];
  for (let y = 0; y < QR_SIZE; y++) {
    let start: number | null = null;
    for (let x = 0; x < QR_SIZE; x++) {
      const index = y * QR_SIZE + x;
      const cell = (binary.charCodeAt(index >> 3) & (1 << (index & 7))) !== 0;
      if (!cell && start !== null) {
        ops.push(`M${start + QR_MARGIN} ${y + QR_MARGIN}h${x - start}v1H${start + QR_MARGIN}z`);
        start = null;
        continue;
      }
      if (x === QR_SIZE - 1) {
        if (!cell) continue;
        if (start === null) ops.push(`M${x + QR_MARGIN},${y + QR_MARGIN} h1v1H${x + QR_MARGIN}z`);
        else ops.push(`M${start + QR_MARGIN},${y + QR_MARGIN} h${x + 1 - start}v1H${start + QR_MARGIN}z`);
        continue;
      }
      if (cell && start === null) start = x;
    }
  }
  return ops.join('');
}

export function TradeQrCode({ asset }: { asset: Asset }) {
  const resolved = getAsset(asset?.symbol);
  const foregroundPath = useMemo(
    () => decodeQrPath(QR_MATRICES.get(resolved.symbol) ?? QR_MATRICES.get(DEFAULT_ASSET.symbol)!),
    [resolved.symbol],
  );
  return createElement(
    'svg',
    { height: 410, width: 410, viewBox: `0 0 ${QR_VIEWBOX} ${QR_VIEWBOX}`, role: 'img' },
    createElement('title', null, `Open ${resolved.name} on Bloxwap`),
    createElement('path', { fill: '#0a0a0a', d: `M0,0 h${QR_VIEWBOX}v${QR_VIEWBOX}H0z`, shapeRendering: 'crispEdges' }),
    createElement('path', { fill: '#ffffff', d: foregroundPath, shapeRendering: 'crispEdges' }),
  );
}
