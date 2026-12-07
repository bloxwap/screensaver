import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evalBezier, labelDecimalsFor, smoothPath, tickSpacingFor, writeSmoothPath } from './chart-math';

test('tick spacing handles invalid prices and rounds to readable intervals', () => {
  for (const price of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) assert.equal(tickSpacingFor(price), 0.01);
  assert.equal(tickSpacingFor(100), 0.01);
  assert.equal(tickSpacingFor(123.45), 0.02);
  assert.equal(tickSpacingFor(0.1), 0.00001);
  assert.equal(tickSpacingFor(0.2), 0.00002);
  assert.equal(tickSpacingFor(0.5), 0.00005);
  assert.equal(tickSpacingFor(0.9), 0.0001);
});

test('label precision follows spacing with a sub-dollar floor', () => {
  assert.equal(labelDecimalsFor(0, 0.5), 4);
  assert.equal(labelDecimalsFor(Number.NaN, 2), 2);
  assert.equal(labelDecimalsFor(0.001, 2), 3);
  assert.equal(labelDecimalsFor(0.00001, 0.5), 5);
  assert.equal(labelDecimalsFor(1, 2), 2);
});

test('smooth paths handle empty, single-point, and linear inputs', () => {
  assert.equal(smoothPath([]), '');
  assert.equal(smoothPath([[2, 3]]), 'M 2,3');
  assert.equal(smoothPath([[0, 0], [2, 3]]), 'M 0,0 L 2,3');
  assert.match(smoothPath([[0, 0], [1, 1], [2, 2]]), /^M 0,0 C .* 2,2$/);
});

test('the spline writer handles duplicate x values, flats, reversals, and tangent clamping', () => {
  const commands: [string, ...number[]][] = [];
  const sink = {
    moveTo: (...args: number[]) => commands.push(['move', ...args]),
    lineTo: (...args: number[]) => commands.push(['line', ...args]),
    cubicTo: (...args: number[]) => commands.push(['cubic', ...args]),
  };
  writeSmoothPath([[0, 0], [0, 1], [1, 1], [2, 0], [3, 0]], sink);
  writeSmoothPath([[0, 0], [1, 100], [2, 100], [3, 100]], sink);
  // Steep slope jump in the same direction forces alpha^2 + beta^2 > 9 clamping.
  writeSmoothPath([[0, 0], [1, 1], [2, 100], [3, 101]], sink);
  assert.equal(commands[0][0], 'move');
  assert.equal(commands.filter(command => command[0] === 'cubic').length, 10);
  for (const command of commands) for (const value of command.slice(1)) assert.ok(Number.isFinite(value));
});

test('the chart easing clamps its endpoints and solves interior values', () => {
  assert.equal(evalBezier(-1), 0);
  assert.equal(evalBezier(0), 0);
  assert.equal(evalBezier(1), 1);
  assert.equal(evalBezier(2), 1);
  assert.ok(Math.abs(evalBezier(0.5) - 0.5) < 1e-9);
  assert.ok(evalBezier(0.25) < 0.25);
  assert.ok(evalBezier(0.75) > 0.75);
});
