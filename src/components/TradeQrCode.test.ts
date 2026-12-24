import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QRCodeSVG } from 'qrcode.react';
import { ASSETS } from '../assets';
import { TradeQrCode } from './TradeQrCode';

test('pre-encoded trade QR codes match QRCodeSVG output byte-for-byte for every catalog asset', () => {
  for (const asset of ASSETS) {
    const actual = renderToStaticMarkup(createElement(TradeQrCode, { asset }));
    const expected = renderToStaticMarkup(createElement(QRCodeSVG, {
      value: asset.tradeUrl,
      size: 410,
      marginSize: 2,
      level: 'Q',
      boostLevel: false,
      bgColor: '#0a0a0a',
      fgColor: '#ffffff',
      title: `Open ${asset.name} on Bloxwap`,
    }));
    assert.equal(actual, expected, `QR SVG mismatch for ${asset.symbol} (${asset.tradeUrl})`);
  }
});
