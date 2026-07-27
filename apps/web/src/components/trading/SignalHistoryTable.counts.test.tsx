import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';

import type { Signal } from '@/types';

function makeSignal(strategyId: string, duration: Signal['duration'] = '5m'): Signal {
  return {
    id: `${strategyId}-1`,
    type: 'CALL',
    price: 100,
    time: 1_700_000_000_000,
    reasons: ['test'],
    confidence: 0.8,
    symbol: 'BTCUSDT',
    timeframe: '5m',
    result: 'pending',
    duration,
    strategyId,
    source: 'realtime',
  };
}

function installBrowserStubs() {
  (globalThis as typeof globalThis & { React: typeof React }).React = React;
  const memoryStorage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key: string) => memoryStorage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        memoryStorage.set(key, value);
      },
      removeItem: (key: string) => {
        memoryStorage.delete(key);
      },
    },
    configurable: true,
  });
}

test('live signal history counts use the same validation filter as the rendered list', async () => {
  installBrowserStubs();

  const { getSignalHistoryTabCounts } = (await import('./SignalHistoryTable')) as any;

  assert.equal(typeof getSignalHistoryTabCounts, 'function');

  const counts = getSignalHistoryTabCounts(
    [
      makeSignal('ngwatch_btc_5m'),
      makeSignal('ngmine_eth_5m'),
    ],
    [makeSignal('official_prod_5m')],
    'live',
  );

  assert.deepEqual(counts, {
    realtime: 0,
    backtest: 1,
  });
});

test('validation signal history counts show validation-only signals', async () => {
  installBrowserStubs();
  const { getSignalHistoryTabCounts } = (await import('./SignalHistoryTable')) as any;

  const counts = getSignalHistoryTabCounts(
    [
      makeSignal('ngwatch_btc_5m'),
      makeSignal('official_prod_5m'),
    ],
    [
      makeSignal('ngmine_eth_5m'),
      makeSignal('official_prod_10m', '10m'),
    ],
    'validation',
  );

  assert.deepEqual(counts, {
    realtime: 1,
    backtest: 1,
  });
});
