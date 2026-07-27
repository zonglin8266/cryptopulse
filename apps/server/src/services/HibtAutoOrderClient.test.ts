import assert from 'node:assert/strict';
import test from 'node:test';

import { buildHibtAutoOrderRequest } from './HibtAutoOrderClient.js';
import type { Signal } from '../types/index.js';

function signal(overrides: Partial<Signal> = {}): Signal {
  return {
    type: 'PUT',
    price: 3600,
    time: 1784820000000,
    reasons: ['test'],
    confidence: 80,
    symbol: 'ETHUSDT',
    timeframe: '5m',
    strategyId: 'ngwatch_eth5_fed2fe',
    ...overrides,
  };
}

test('maps an accepted ETH PUT signal to a HIBT auto order request', () => {
  assert.deepEqual(
    buildHibtAutoOrderRequest(signal(), '5m', 3601.2),
    {
      signalId: 'ETHUSDT:5m:1784820000000:ngwatch_eth5_fed2fe:PUT',
      symbol: 'eth_usdt',
      direction: -1,
      timeUnit: 5,
      source: {
        symbol: 'ETHUSDT',
        signalType: 'PUT',
        strategyId: 'ngwatch_eth5_fed2fe',
        timeframe: '5m',
        duration: '5m',
        signalTime: 1784820000000,
        signalPrice: 3601.2,
      },
    },
  );
});

test('rejects unsupported signal direction and duration', () => {
  assert.throws(
    () => buildHibtAutoOrderRequest(signal({ type: 'NEUTRAL' }), '5m', 3600),
    /unsupported HIBT signal direction/,
  );
  assert.throws(
    () => buildHibtAutoOrderRequest(signal(), '30m', 3600),
    /unsupported HIBT duration/,
  );
});
