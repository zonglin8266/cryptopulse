import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import Fastify from 'fastify';

function useTempCwd(name: string): string {
  const cwd = path.join(
    tmpdir(),
    `cryptopulse-${name}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  mkdirSync(path.join(cwd, 'data'), { recursive: true });
  process.chdir(cwd);
  return cwd;
}

async function importFresh<T = any>(relativePath: string): Promise<T> {
  const url = pathToFileURL(path.join(import.meta.dirname, relativePath));
  url.search = `?t=${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return import(url.href) as Promise<T>;
}

async function importShared<T = any>(relativePath: string): Promise<T> {
  const url = pathToFileURL(path.join(import.meta.dirname, relativePath));
  return import(url.href) as Promise<T>;
}

function fixtureStrategy(id: string, enabled = true) {
  return {
    id,
    name: id,
    description: 'test strategy',
    direction: 'long' as const,
    holdingPeriod: '10m' as const,
    enabled,
    sessions: ['asia', 'europe', 'us', 'late'] as const,
    regimes: ['Squeeze' as const],
    historicalWinRate: 61,
    historicalTrades: 30,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: {},
  };
}

function clearDenque(queue: any): void {
  while (queue?.length > 0) queue.shift();
}

function candle(time: number, close: number) {
  return {
    time,
    open: close,
    high: close + 0.5,
    low: close - 0.5,
    close,
    volume: 1,
  };
}

test('webhook service flags unsafe persisted runtime config and blocks live signal push', async (t) => {
  const originalCwd = process.cwd();
  t.after(() => process.chdir(originalCwd));
  const cwd = useTempCwd('webhook-risk');
  writeFileSync(path.join(cwd, 'data', 'webhook-config.json'), JSON.stringify({
    enabled: true,
    filters: {
      aiApprovedOnly: false,
      btcEnabled: true,
      ethEnabled: true,
      minWinRate: 0,
      duration5mEnabled: true,
      duration10mEnabled: true,
      duration30mEnabled: true,
    },
    bettingMode: 'win_ladder',
  }));

  const { webhookService } = await importFresh('../services/WebhookService.js');
  assert.equal(typeof webhookService.getRiskControlStatus, 'function');
  const status = webhookService.getRiskControlStatus();

  assert.equal(status.safe, false);
  assert.equal(status.liveSignalPushBlocked, true);
  assert.match(status.warnings.join('\n'), /aiApprovedOnly/);
  assert.match(status.warnings.join('\n'), /bettingMode/);
  assert.deepEqual(
    webhookService.shouldPush({
      symbol: 'BTCUSDT',
      aiApproved: true,
      historicalWinRate: 90,
      duration: '10m',
    }),
    { should: false, reason: 'Webhook risk controls unsafe' },
  );
});

test('ETH strategy toggle persists before returning', async (t) => {
  const originalCwd = process.cwd();
  t.after(() => process.chdir(originalCwd));
  useTempCwd('eth-persist');

  const { strategyPersistence } = await importFresh('../services/StrategyPersistence.js');
  const { ethStrategyManager } = await importFresh('../config/strategies.js');
  const strategy = fixtureStrategy('eth-persist-test', true);
  assert.equal(strategyPersistence.saveStrategy(strategy, 'ETHUSDT'), true);
  assert.equal(ethStrategyManager.addStrategy(strategy), true);

  assert.equal(ethStrategyManager.setStrategyEnabled(strategy.id, false), true);

  const reloaded = strategyPersistence.getStrategy(strategy.id);
  assert.equal(reloaded?.enabled, false);
});

test('persisted strategy state overlays already-loaded in-memory strategies', async (t) => {
  const originalCwd = process.cwd();
  t.after(() => process.chdir(originalCwd));
  useTempCwd('strategy-overlay');

  await importFresh('../services/StrategyPersistence.js');
  const { btcFactorStrategyManager } = await importFresh('../config/strategies.js');
  const strategy = {
    ...fixtureStrategy('overlay-existing-test', true),
    factors: ['mom5_deep_neg'],
  };
  (btcFactorStrategyManager as any).strategies.set(strategy.id, { ...strategy, enabled: true });
  (btcFactorStrategyManager as any).factorStrategies.set(strategy.id, { ...strategy, enabled: true });
  const persistence = (await importShared('../services/StrategyPersistence.js')).strategyPersistence;

  assert.equal(persistence.saveStrategy({ ...strategy, enabled: false }, 'BTCUSDT'), true);
  await btcFactorStrategyManager.initialize();

  assert.equal(btcFactorStrategyManager.getStrategy(strategy.id)?.enabled, false);
  assert.equal(btcFactorStrategyManager.getFactorStrategy(strategy.id)?.enabled, false);
});

test('batch-toggle honors symbol scope and reports partial failure', async (t) => {
  const originalCwd = process.cwd();
  t.after(() => process.chdir(originalCwd));
  useTempCwd('batch-toggle');

  const { strategiesRoutes } = await importFresh('../routes/strategies.js');
  const { strategyPersistence } = await importShared('../services/StrategyPersistence.js');
  const { btcFactorStrategyManager, ethStrategyManager } = await importShared('../config/strategies.js');
  const btc = fixtureStrategy('btc-only', true);
  const eth = fixtureStrategy('eth-only', true);
  assert.equal(strategyPersistence.saveStrategy(btc, 'BTCUSDT'), true);
  assert.equal(strategyPersistence.saveStrategy(eth, 'ETHUSDT'), true);
  assert.equal(btcFactorStrategyManager.addStrategy({ ...btc, factors: ['squeeze'] }, 'BTCUSDT'), true);
  assert.equal(ethStrategyManager.addStrategy(eth), true);
  t.after(() => {
    btcFactorStrategyManager.deleteStrategy(btc.id);
    ethStrategyManager.deleteStrategy(eth.id);
  });

  const app = Fastify({ logger: false });
  t.after(() => app.close());
  await app.register(strategiesRoutes, { prefix: '/api' });

  const response = await app.inject({
    method: 'POST',
    url: '/api/strategies/batch-toggle',
    payload: {
      symbol: 'ETHUSDT',
      enabled: false,
      ids: [eth.id, btc.id],
    },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.success, false);
  assert.deepEqual(body.data.ids, [eth.id]);
  assert.deepEqual(body.data.missingIds, [btc.id]);
  assert.equal(ethStrategyManager.getStrategy(eth.id)?.enabled, false);
  assert.equal(btcFactorStrategyManager.getStrategy(btc.id)?.enabled, true);
});

test('strategy detail route honors symbol query scope', async (t) => {
  const originalCwd = process.cwd();
  t.after(() => process.chdir(originalCwd));
  useTempCwd('detail-symbol-scope');

  const { strategiesRoutes } = await importFresh('../routes/strategies.js');
  const { ethStrategyManager } = await importShared('../config/strategies.js');
  const eth = fixtureStrategy('eth-detail-only', true);
  assert.equal(ethStrategyManager.addStrategy(eth), true);
  t.after(() => {
    ethStrategyManager.deleteStrategy(eth.id);
  });

  const app = Fastify({ logger: false });
  t.after(() => app.close());
  await app.register(strategiesRoutes, { prefix: '/api' });

  const ethResponse = await app.inject({
    method: 'GET',
    url: `/api/strategies/${eth.id}?symbol=ETHUSDT`,
  });
  assert.equal(ethResponse.statusCode, 200);
  assert.equal(ethResponse.json().data.id, eth.id);

  const btcResponse = await app.inject({
    method: 'GET',
    url: `/api/strategies/${eth.id}?symbol=BTCUSDT`,
  });
  assert.equal(btcResponse.statusCode, 404);
});

test('BTC structured factor evaluation ignores a still-forming 1m candle', async (t) => {
  const originalCwd = process.cwd();
  t.after(() => process.chdir(originalCwd));
  useTempCwd('closed-bar');

  const { ConfigurableStrategyService } = await importFresh('../services/ConfigurableStrategyService.js');
  const { btcFactorStrategyManager } = await importShared('../config/strategies.js');
  const { getMarketService } = await importShared('../services/MarketService.js');
  btcFactorStrategyManager.deleteStrategy('btc-only');
  btcFactorStrategyManager.deleteStrategy('eth-only');
  (global as any).filterSettings = { enableRegimeFilter: false, enableSessionFilter: false };
  t.after(() => {
    delete (global as any).filterSettings;
  });

  const strategy = {
    ...fixtureStrategy('forming-rsi-test', true),
    direction: 'long' as const,
    factors: [],
    structuredFactors: [{ id: 'RSI_OVERSOLD', value: 30 }],
  };
  assert.equal(btcFactorStrategyManager.addStrategy(strategy as any, 'BTCUSDT'), true);
  t.after(() => {
    btcFactorStrategyManager.deleteStrategy(strategy.id);
  });

  const market = getMarketService('BTCUSDT') as any;
  const priceBuffer = market.priceBuffers.get('1m');
  const finalizedBuffer = market.finalizedPriceBuffers.get('1m');
  clearDenque(priceBuffer);
  clearDenque(finalizedBuffer);
  market.currentKlines.clear();

  const currentMinute = Math.floor(Date.now() / 60_000) * 60 + 60;
  const firstClosed = currentMinute - 50 * 60;
  for (let i = 0; i < 50; i += 1) {
    const bar = candle(firstClosed + i * 60, 100);
    priceBuffer.push(bar);
    finalizedBuffer.push(bar);
  }
  const forming = candle(currentMinute, 40);
  priceBuffer.push(forming);
  market.currentKlines.set('1m', forming);

  const signal = ConfigurableStrategyService.analyzeRealtime({
    symbol: 'BTCUSDT',
    realtimePrice: forming.close,
    holdingPeriod: '10m',
    regime: 'SIDEWAYS',
  });

  assert.equal(signal, null);
});

test('BTC legacy factor-array strategies also ignore forming price action', async (t) => {
  const originalCwd = process.cwd();
  t.after(() => process.chdir(originalCwd));
  useTempCwd('closed-bar-legacy-factors');

  const { ConfigurableStrategyService } = await importFresh('../services/ConfigurableStrategyService.js');
  const { btcFactorStrategyManager } = await importShared('../config/strategies.js');
  const { getMarketService } = await importShared('../services/MarketService.js');
  (global as any).filterSettings = { enableRegimeFilter: false, enableSessionFilter: false };
  t.after(() => {
    delete (global as any).filterSettings;
  });

  const strategy = {
    ...fixtureStrategy('legacy-forming-mom-test', true),
    direction: 'long' as const,
    factors: ['mom5_deep_neg'],
  };
  assert.equal(btcFactorStrategyManager.addStrategy(strategy as any, 'BTCUSDT'), true);
  t.after(() => {
    btcFactorStrategyManager.deleteStrategy(strategy.id);
  });

  const market = getMarketService('BTCUSDT') as any;
  const priceBuffer = market.priceBuffers.get('1m');
  const finalizedBuffer = market.finalizedPriceBuffers.get('1m');
  clearDenque(priceBuffer);
  clearDenque(finalizedBuffer);
  market.currentKlines.clear();

  const currentMinute = Math.floor(Date.now() / 60_000) * 60 + 60;
  const firstClosed = currentMinute - 50 * 60;
  for (let i = 0; i < 50; i += 1) {
    const bar = candle(firstClosed + i * 60, 100);
    priceBuffer.push(bar);
    finalizedBuffer.push(bar);
  }
  const forming = candle(currentMinute, 40);
  priceBuffer.push(forming);
  market.currentKlines.set('1m', forming);

  const signal = ConfigurableStrategyService.analyzeRealtime({
    symbol: 'BTCUSDT',
    realtimePrice: forming.close,
    holdingPeriod: '10m',
    regime: 'SIDEWAYS',
  });

  assert.equal(signal, null);
});

test('signals carry closed-bar provenance for live audit', async (t) => {
  const originalCwd = process.cwd();
  t.after(() => process.chdir(originalCwd));
  useTempCwd('closed-bar-provenance');

  const { ConfigurableStrategyService } = await importFresh('../services/ConfigurableStrategyService.js');
  const { btcFactorStrategyManager } = await importShared('../config/strategies.js');
  const { getMarketService } = await importShared('../services/MarketService.js');
  btcFactorStrategyManager.deleteStrategy('btc-only');
  btcFactorStrategyManager.deleteStrategy('eth-only');
  btcFactorStrategyManager.deleteStrategy('forming-rsi-test');
  (global as any).filterSettings = { enableRegimeFilter: false, enableSessionFilter: false };
  t.after(() => {
    delete (global as any).filterSettings;
  });

  const strategy = {
    ...fixtureStrategy('closed-rsi-test', true),
    direction: 'long' as const,
    factors: [],
    structuredFactors: [{ id: 'RSI_OVERSOLD', value: 30 }],
  };
  assert.equal(btcFactorStrategyManager.addStrategy(strategy as any, 'BTCUSDT'), true);
  t.after(() => {
    btcFactorStrategyManager.deleteStrategy(strategy.id);
  });

  const market = getMarketService('BTCUSDT') as any;
  const priceBuffer = market.priceBuffers.get('1m');
  const finalizedBuffer = market.finalizedPriceBuffers.get('1m');
  clearDenque(priceBuffer);
  clearDenque(finalizedBuffer);
  market.currentKlines.clear();

  const currentMinute = Math.floor(Date.now() / 60_000) * 60 + 60;
  const firstClosed = currentMinute - 50 * 60;
  for (let i = 0; i < 49; i += 1) {
    const bar = candle(firstClosed + i * 60, 100);
    priceBuffer.push(bar);
    finalizedBuffer.push(bar);
  }
  const lastClosed = candle(firstClosed + 49 * 60, 40);
  priceBuffer.push(lastClosed);
  finalizedBuffer.push(lastClosed);
  const forming = candle(currentMinute, 100);
  priceBuffer.push(forming);
  market.currentKlines.set('1m', forming);

  const signal = ConfigurableStrategyService.analyzeRealtime({
    symbol: 'BTCUSDT',
    realtimePrice: forming.close,
    holdingPeriod: '10m',
    regime: 'SIDEWAYS',
  });

  assert.equal(signal?.strategyId, strategy.id);
  assert.deepEqual(signal?.decisionContext?.closedBarProvenance, {
    sourceTimeframe: '1m',
    usedClosedBarTime: lastClosed.time * 1000,
    usedClosedBarIndex: 49,
    closedBarsAvailable: 50,
    ignoredFormingBarTime: forming.time * 1000,
  });
});
