import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  bundleHash,
  candidateId,
  familyHash,
  loadAttestedStrategyEngine,
  resolveAttestedEngineModuleUrl,
  validateFrozenFamily,
  type FrozenShadowFamily,
} from './ResearchShadowContract.js';
import {
  createResearchShadowServiceFromEnvironment,
  ResearchShadowService,
  type ResearchShadowDependencies,
} from './ResearchShadowService.js';
import { ResearchShadowRecorderClient } from './ResearchShadowRecorderClient.js';
import { MarketService } from './MarketService.js';
import { klineSqliteService } from './KlineSqliteService.js';
import { tickStorage } from './TickStorageService.js';

const HASH = {
  engine: 'e'.repeat(64),
  service: 'a'.repeat(64),
  source: '3'.repeat(64),
  implementation: '4'.repeat(64),
};

const EXPECTED_SOURCE_FIELDS = [
  'open', 'high', 'low', 'close', 'volume', 'taker_buy', 'trade_count',
] as const;

function fixtureFamily(): FrozenShadowFamily {
  const candidate = {
    candidate_schema_version: 1,
    factor_instances: ['RSI_OVERSOLD@30'],
    primary_factor_id: 'RSI_OVERSOLD@30',
    direction: 'LONG',
    symbol: 'BTCUSDT',
    horizon: 3,
    thesis: 'MEAN_REVERSION',
    research_config_hash: '1'.repeat(64),
    factor_config_hash: '2'.repeat(64),
    label_version: 'NEXT_OPEN_EXACT_CLOSE_V1',
    execution_version: 'NEXT_OPEN_EXACT_CLOSE_TIE_LOSS_1BP_V1',
  } as const;
  const factor = {
    instance_id: 'RSI_OVERSOLD@30',
    factor_id: 'RSI_OVERSOLD',
    parameter: 30,
    normalized_parameter: '30',
    factor_family: 'RSI_MR',
    thesis_family: 'MEAN_REVERSION',
    exclusion_group: 'RSI',
    lookback_bars: 15,
    required_symbol_roles: ['SELF'],
    direction: 'LONG',
    may_be_primary: true,
  };
  const execution = {
    entry_rule: 'NEXT_BAR_OPEN',
    settlement_rule: 'EXACT_HORIZON_CLOSE',
    tie_rule: 'LOSS',
  };
  const member: any = {
    enabled: false,
    mode: 'SHADOW_ONLY',
    candidate_id: candidateId(candidate),
    candidate_version_hash: '',
    candidate,
    factor_instances: [factor],
    required_symbols: ['BTCUSDT'],
    expected_source_fields: [...EXPECTED_SOURCE_FIELDS],
    execution_contract: execution,
    engine_bundle_hash: HASH.engine,
    source_manifest_hash: HASH.source,
    implementation_manifest_hash: HASH.implementation,
    shadow_service_hash: HASH.service,
  };
  member.candidate_version_hash = familyHash(
    'newguess.remine.shadow-candidate-version.v1',
    {
      candidate,
      factor_instances: [factor],
      expected_source_fields: [...EXPECTED_SOURCE_FIELDS],
      execution_contract: execution,
      engine_bundle_hash: HASH.engine,
      source_manifest_hash: HASH.source,
      implementation_manifest_hash: HASH.implementation,
      shadow_service_hash: HASH.service,
    },
  );
  const family: any = {
    schema: 'newguess.remine.frozen-shadow-family',
    version: 1,
    generation_id: 'g1',
    enabled: false,
    mode: 'SHADOW_ONLY',
    shadow_state: 'READY',
    frozen_at_utc: '2026-07-20T00:00:00Z',
    shadow_start_utc: '2026-07-20T00:01:00Z',
    assessment_cutoff_utc: '2026-09-18T00:01:00Z',
    assessment_at_utc: '2026-09-18T00:02:30Z',
    engine_bundle_hash: HASH.engine,
    shadow_service_hash: HASH.service,
    historical_report_sha256: '5'.repeat(64),
    generation_manifest_hash: '6'.repeat(64),
    research_config_hash: '1'.repeat(64),
    factor_config_hash: '2'.repeat(64),
    code_hash: '7'.repeat(64),
    execution_contract: execution,
    members: [member],
  };
  family.family_hash = familyHash(
    'newguess.remine.disabled-shadow-family.v1', family,
  );
  return family;
}

function rehashFixture(family: any): void {
  const member = family.members[0];
  member.candidate_id = candidateId(member.candidate);
  member.candidate_version_hash = familyHash(
    'newguess.remine.shadow-candidate-version.v1',
    {
      candidate: member.candidate,
      factor_instances: member.factor_instances,
      expected_source_fields: member.expected_source_fields,
      execution_contract: member.execution_contract,
      engine_bundle_hash: member.engine_bundle_hash,
      source_manifest_hash: member.source_manifest_hash,
      implementation_manifest_hash: member.implementation_manifest_hash,
      shadow_service_hash: member.shadow_service_hash,
    },
  );
  const identity = { ...family };
  delete identity.family_hash;
  family.family_hash = familyHash(
    'newguess.remine.disabled-shadow-family.v1', identity,
  );
}

function setLookback(family: any, lookback: number): void {
  family.members[0].factor_instances[0].lookback_bars = lookback;
  rehashFixture(family);
}

test('canonical hashes match Python Task 8 vectors', () => {
  const family = fixtureFamily();
  assert.equal(
    family.members[0].candidate_id,
    '1b5e90eec4b95ea9014cad9ae329585d6b7255d3f66604eb6d62d316a86f8db5',
  );
  assert.equal(
    family.members[0].candidate_version_hash,
    '560b490d5a2160288e991a0a1fb763afdb975f786625f908bb050c37ca2149d3',
  );
  assert.equal(
    family.family_hash,
    '6b0f256b8fcf43335073c716757ce7b3ce892e849c218a358a521a8b03a50be7',
  );
  assert.equal(validateFrozenFamily(family).family_hash, family.family_hash);

  const secondAlignedFreeze = fixtureFamily() as any;
  secondAlignedFreeze.frozen_at_utc = '2026-07-19T12:34:56Z';
  rehashFixture(secondAlignedFreeze);
  assert.equal(
    validateFrozenFamily(secondAlignedFreeze).frozen_at_utc,
    '2026-07-19T12:34:56Z',
  );
});

test('bundle hashes preserve Task 3 and Task 8 newline contracts', () => {
  const records = [
    { name: 'z.js', sha256: '2'.repeat(64) },
    { name: 'a.js', sha256: '1'.repeat(64) },
  ];
  assert.equal(
    bundleHash(records, false),
    '2b9fa7fc358c4104f311e008e33d138cdf59dbd030be945f445a52834641602d',
  );
  assert.equal(
    bundleHash(records, true),
    '111b19403461f481ab7d67b22a06d9df916119e423bfb55a251cf4a1c708e099',
  );
});

test('loads and executes the exact attested Task 3 engine artifact', async () => {
  const moduleUrl = resolveAttestedEngineModuleUrl(import.meta.url);
  assert.match(moduleUrl.pathname, /\/dist-factor-export\/services\/StrategyEngine\.js$/);
  const expectedHash = createHash('sha256')
    .update(readFileSync(moduleUrl))
    .digest('hex');
  const loaded = await loadAttestedStrategyEngine(moduleUrl, expectedHash);
  assert.equal(loaded.moduleUrl.href, moduleUrl.href);
  assert.equal(loaded.sha256, expectedHash);
  assert.equal(typeof loaded.engine.buildContext, 'function');
  assert.equal(typeof loaded.engine.getFactorLibrary, 'function');
  const context = loaded.engine.buildContext([{
    time: 1_784_505_660_000,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 0,
  }]);
  assert.deepEqual(context.closes, [100]);
});

test('family validation rejects enabled or operational fields anywhere', () => {
  const enabled = fixtureFamily() as any;
  enabled.members[0].enabled = true;
  enabled.family_hash = familyHash(
    'newguess.remine.disabled-shadow-family.v1',
    Object.fromEntries(Object.entries(enabled).filter(([key]) => key !== 'family_hash')),
  );
  assert.throws(() => validateFrozenFamily(enabled), /enabled/);

  const operational = fixtureFamily() as any;
  operational.members[0].candidate.metadata = { orderSize: 1 };
  operational.family_hash = familyHash(
    'newguess.remine.disabled-shadow-family.v1',
    Object.fromEntries(Object.entries(operational).filter(([key]) => key !== 'family_hash')),
  );
  assert.throws(() => validateFrozenFamily(operational), /prohibited/);

  const outOfScope = fixtureFamily() as any;
  outOfScope.members[0].candidate.direction = 'SIDEWAYS';
  rehashFixture(outOfScope);
  assert.throws(() => validateFrozenFamily(outOfScope), /candidate contract/);

  const extraContext = fixtureFamily() as any;
  extraContext.members[0].required_symbols = ['BTCUSDT', 'ETHUSDT'];
  rehashFixture(extraContext);
  assert.throws(() => validateFrozenFamily(extraContext), /required_symbols/);
});

test('recorder client permits exact loopback routes and coalesces retries', async () => {
  assert.throws(
    () => new ResearchShadowRecorderClient(
      'https://127.0.0.1:8788/remine-shadow/bar',
      'http://127.0.0.1:8788/remine-shadow/event',
    ),
    /exact local route/,
  );
  assert.throws(
    () => new ResearchShadowRecorderClient(
      'http://127.0.0.1:8788/remine-shadow/bar?x=1',
      'http://127.0.0.1:8788/remine-shadow/event',
    ),
    /exact local route/,
  );

  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('', { status: calls === 1 ? 503 : 202 });
  }) as typeof fetch;
  try {
    const client = new ResearchShadowRecorderClient(
      'http://localhost:8788/remine-shadow/bar',
      'http://127.0.0.1:8788/remine-shadow/event',
      50,
      2,
    );
    const payload = { bar_id: 'b'.repeat(64) };
    await Promise.all([client.postBar(payload), client.postBar(payload)]);
    await client.postBar(payload);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function bar(openTimeSec: number, price: number): {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuy?: number;
  tradeCount?: number;
} {
  return {
    time: openTimeSec,
    open: price,
    high: price + 1,
    low: price - 1,
    close: price + 0.5,
    volume: 10,
    takerBuy: 4,
    tradeCount: 7,
  };
}

function handleOKXCandleForTest(
  market: MarketService,
  candle: string[],
): void {
  const original = klineSqliteService.addKline;
  klineSqliteService.addKline = () => {};
  try {
    (market as any).handleOKXCandle(candle, '1m', 'BTC-USDT-SWAP');
  } finally {
    klineSqliteService.addKline = original;
  }
}

function handleOKXTradeForTest(
  market: MarketService,
  tradeId: string,
  timestampMs: number,
  size: string,
  side: 'buy' | 'sell',
): void {
  const original = tickStorage.addTick;
  tickStorage.addTick = () => {};
  try {
    (market as any).handleOKXTrade({
      instId: 'BTC-USDT-SWAP',
      tradeId,
      px: '100',
      sz: size,
      side,
      ts: String(timestampMs),
    });
  } finally {
    tickStorage.addTick = original;
  }
}

test('MarketService exposes only exchange-confirmed 1m bars and freezes zero flow', () => {
  const market = new MarketService('BTCUSDT');
  const handle = (candle: string[]) => handleOKXCandleForTest(market, candle);
  const openMs = 1_784_505_780_000;
  handle([
    String(openMs), '100', '101', '99', '100.5', '0', '0', '0', '0',
  ]);
  assert.deepEqual(market.getFinalizedPriceBuffer('1m'), []);

  handle([
    String(openMs), '100', '101', '99', '100.5', '0', '0', '0', '1',
  ]);
  const confirmed = market.getFinalizedPriceBuffer('1m');
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].takerBuy, 0);
  assert.equal(confirmed[0].tradeCount, 0);

  handle([
    String(openMs), '900', '901', '899', '900.5', '10', '0', '0', '0',
  ]);
  assert.deepEqual(market.getFinalizedPriceBuffer('1m'), confirmed);
});

test('MarketService excludes confirmed positive-volume candles without flow', () => {
  const market = new MarketService('BTCUSDT');
  const handle = (candle: string[]) => handleOKXCandleForTest(market, candle);
  const openMs = 1_784_505_840_000;
  handle([
    String(openMs), '100', '101', '99', '100.5', '10', '0', '0', '1',
  ]);

  assert.equal(market.getPriceBuffer('1m').length, 1);
  assert.equal(market.getPriceBuffer('1m')[0].close, 100.5);
  handle([
    String(openMs + 60_000), '101', '101', '101', '101', '0', '0', '0', '1',
  ]);
  assert.equal(
    market.getFinalizedPriceBuffer('1m').some((bar) => bar.time === openMs / 1000),
    false,
  );
});

test('MarketService retains partial flow until a later barrier completes it', () => {
  const market = new MarketService('BTCUSDT');
  const handle = (candle: string[]) => handleOKXCandleForTest(market, candle);
  const openMs = 1_784_505_900_000;
  handleOKXTradeForTest(market, '1001', openMs + 1_000, '2', 'buy');
  handle([
    String(openMs), '100', '101', '99', '100.5', '10', '0', '0', '1',
  ]);
  handle([
    String(openMs + 60_000), '101', '101', '101', '101', '0', '0', '0', '1',
  ]);
  assert.equal(
    market.getFinalizedPriceBuffer('1m').some((bar) => bar.time === openMs / 1000),
    false,
  );
  assert.equal((market as any).pendingConfirmedM1.has(openMs / 1000), true);

  handleOKXTradeForTest(market, '1002', openMs + 2_000, '3', 'sell');
  handleOKXTradeForTest(market, '1003', openMs + 3_000, '5', 'buy');
  handle([
    String(openMs + 120_000), '102', '102', '102', '102', '0', '0', '0', '1',
  ]);

  const finalized = market.getFinalizedPriceBuffer('1m').find(
    (bar) => bar.time === openMs / 1000,
  );
  assert.ok(finalized);
  assert.equal(finalized.takerBuy, 7);
  assert.equal(finalized.tradeCount, 3);
});

test('MarketService counts a duplicate trade ID exactly once', () => {
  const market = new MarketService('BTCUSDT');
  const handle = (candle: string[]) => handleOKXCandleForTest(market, candle);
  const openMs = 1_784_506_260_000;
  handleOKXTradeForTest(market, '2001', openMs + 1_000, '4', 'buy');
  handleOKXTradeForTest(market, '2001', openMs + 1_000, '4', 'buy');
  handleOKXTradeForTest(market, '2002', openMs + 2_000, '6', 'sell');
  handle([
    String(openMs), '100', '101', '99', '100.5', '10', '0', '0', '1',
  ]);
  handle([
    String(openMs + 60_000), '101', '101', '101', '101', '0', '0', '0', '1',
  ]);

  const finalized = market.getFinalizedPriceBuffer('1m').find(
    (bar) => bar.time === openMs / 1000,
  );
  assert.ok(finalized);
  assert.equal(finalized.takerBuy, 4);
  assert.equal(finalized.tradeCount, 2);

  handleOKXTradeForTest(market, '2003', openMs + 3_000, '100', 'buy');
  const frozen = market.getFinalizedPriceBuffer('1m').find(
    (bar) => bar.time === openMs / 1000,
  );
  assert.deepEqual(frozen, finalized);
  assert.equal((market as any).flowByMinute.has(openMs / 1000), false);
});

test('MarketService excludes invalid trade IDs and sizes from shadow flow', () => {
  const market = new MarketService('BTCUSDT');
  const openMs = 1_784_506_380_000;
  handleOKXTradeForTest(market, '', openMs + 1_000, '2', 'buy');
  handleOKXTradeForTest(market, 'bad id', openMs + 2_000, '2', 'buy');
  handleOKXTradeForTest(market, '4001', openMs + 3_000, 'NaN', 'buy');
  handleOKXTradeForTest(market, '4002', openMs + 4_000, '-1', 'sell');
  assert.equal((market as any).flowByMinute.has(openMs / 1000), false);
});

test('MarketService retains but never freezes a total-volume mismatch', () => {
  const market = new MarketService('BTCUSDT');
  const handle = (candle: string[]) => handleOKXCandleForTest(market, candle);
  const openMs = 1_784_506_440_000;
  handleOKXTradeForTest(market, '3001', openMs + 1_000, '4', 'buy');
  handleOKXTradeForTest(market, '3002', openMs + 2_000, '5', 'sell');
  handle([
    String(openMs), '100', '101', '99', '100.5', '10', '0', '0', '1',
  ]);
  handle([
    String(openMs + 60_000), '101', '101', '101', '101', '0', '0', '0', '1',
  ]);
  handle([
    String(openMs + 120_000), '102', '102', '102', '102', '0', '0', '0', '1',
  ]);

  assert.equal(
    market.getFinalizedPriceBuffer('1m').some((bar) => bar.time === openMs / 1000),
    false,
  );
  assert.equal((market as any).pendingConfirmedM1.has(openMs / 1000), true);
});

test('MarketService does not finalize invalid trade accumulators', () => {
  const market = new MarketService('BTCUSDT');
  const handle = (candle: string[]) => handleOKXCandleForTest(market, candle);
  const cases = [
    { buy: Number.NaN, total: 10, count: 2, tradeIds: new Set(['1', '2']) },
    { buy: -1, total: 10, count: 2, tradeIds: new Set(['1', '2']) },
    { buy: 11, total: 10, count: 2, tradeIds: new Set(['1', '2']) },
    { buy: 4, total: 10, count: 0, tradeIds: new Set<string>() },
    { buy: 4, total: 10, count: 2, tradeIds: new Set(['1']) },
  ];
  for (const [index, flow] of cases.entries()) {
    const openMs = 1_784_505_960_000 + index * 60_000;
    (market as any).flowByMinute.set(openMs / 1000, flow);
    handle([
      String(openMs), '100', '101', '99', '100.5', '10', '0', '0', '1',
    ]);
  }
  const barrierMs = 1_784_505_960_000 + cases.length * 60_000;
  handle([
    String(barrierMs), '101', '101', '101', '101', '0', '0', '0', '1',
  ]);

  assert.equal(market.getPriceBuffer('1m').length, cases.length + 1);
  assert.equal(
    market.getFinalizedPriceBuffer('1m').some(
      (bar) => bar.time < barrierMs / 1000,
    ),
    false,
  );
});

test('MarketService rejects zero-volume candles with nonzero flow', () => {
  const market = new MarketService('BTCUSDT');
  const handle = (candle: string[]) => handleOKXCandleForTest(market, candle);
  const openMs = 1_784_506_320_000;
  (market as any).flowByMinute.set(openMs / 1000, {
    buy: 0, total: 0, count: 1, tradeIds: new Set(['1']),
  });
  handle([
    String(openMs), '100', '100', '100', '100', '0', '0', '0', '1',
  ]);
  handle([
    String(openMs + 60_000), '100', '100', '100', '100', '0', '0', '0', '1',
  ]);

  assert.equal(
    market.getFinalizedPriceBuffer('1m').some((bar) => bar.time === openMs / 1000),
    false,
  );
});

test('frozen expected source fields are exact, hash-bound, and exposed in health', async () => {
  const family = fixtureFamily();
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => Date.parse('2026-07-20T00:03:10Z'),
      getBars: () => [bar(1784505660, 100), bar(1784505720, 101)],
      evaluate: () => false,
      postBar: async () => {},
      postEvent: async () => {},
    },
  );
  await service.initialize();
  assert.deepEqual(service.health().required_source_symbols, ['BTCUSDT']);
  assert.deepEqual(service.health().expected_source_fields, EXPECTED_SOURCE_FIELDS);
  assert.equal(service.health().generation_manifest_hash, family.generation_manifest_hash);

  const missing = fixtureFamily() as any;
  missing.members[0].expected_source_fields = EXPECTED_SOURCE_FIELDS.slice(0, -1);
  rehashFixture(missing);
  assert.throws(() => validateFrozenFamily(missing), /expected_source_fields/);
});

test('evaluator exceptions emit one stable ERROR and invalidate only after ACK', async () => {
  const family = fixtureFamily();
  setLookback(family, 1);
  let now = Date.parse('2026-07-20T00:02:10Z');
  const snapshots: Record<string, ReturnType<typeof bar>[]> = {
    BTCUSDT: [bar(1784505660, 100)],
    ETHUSDT: [bar(1784505660, 200)],
  };
  const attempts: any[] = [];
  let fail = true;
  let evaluations = 0;
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => now,
      getBars: (symbol) => snapshots[symbol],
      evaluate: async () => {
        evaluations += 1;
        throw new Error('unstable raw exception text');
      },
      postBar: async () => {},
      postEvent: async (payload) => {
        attempts.push(structuredClone(payload));
        if (fail) {
          fail = false;
          throw new Error('transient event failure');
        }
      },
    },
  );
  await service.initialize();
  snapshots.BTCUSDT.push(bar(1784505720, 101), bar(1784505780, 102));
  snapshots.ETHUSDT.push(bar(1784505720, 201), bar(1784505780, 202));
  now = Date.parse('2026-07-20T00:03:05Z');

  await service.poll();
  assert.equal(service.health().state, 'COLLECTING');
  await service.poll();
  assert.equal(service.health().state, 'INVALIDATED');
  assert.equal(service.health().reason, 'FACTOR_EVALUATION_FAILED');
  assert.equal(evaluations, 1);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(attempts[0].event_type, 'ERROR');
  assert.equal(attempts[0].error_code, 'FACTOR_EVALUATION_FAILED');
  assert.equal('error' in attempts[0], false);
});

test('an ACKed evaluator ERROR stops evaluation of later family members', async () => {
  const family = fixtureFamily() as any;
  setLookback(family, 1);
  const second = structuredClone(family.members[0]);
  second.candidate.symbol = 'ETHUSDT';
  second.required_symbols = ['ETHUSDT'];
  second.candidate_id = candidateId(second.candidate);
  second.candidate_version_hash = familyHash(
    'newguess.remine.shadow-candidate-version.v1',
    {
      candidate: second.candidate,
      factor_instances: second.factor_instances,
      expected_source_fields: second.expected_source_fields,
      execution_contract: second.execution_contract,
      engine_bundle_hash: second.engine_bundle_hash,
      source_manifest_hash: second.source_manifest_hash,
      implementation_manifest_hash: second.implementation_manifest_hash,
      shadow_service_hash: second.shadow_service_hash,
    },
  );
  family.members.push(second);
  const identity = { ...family };
  delete identity.family_hash;
  family.family_hash = familyHash(
    'newguess.remine.disabled-shadow-family.v1', identity,
  );
  let now = Date.parse('2026-07-20T00:02:10Z');
  const snapshots: Record<string, ReturnType<typeof bar>[]> = {
    BTCUSDT: [bar(1784505660, 100)],
    ETHUSDT: [bar(1784505660, 200)],
  };
  let evaluations = 0;
  const errors: unknown[] = [];
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => now,
      getBars: (symbol) => snapshots[symbol],
      evaluate: async () => {
        evaluations += 1;
        throw new Error('factor failure');
      },
      postBar: async () => {},
      postEvent: async (payload) => { errors.push(payload); },
    },
  );
  await service.initialize();
  snapshots.BTCUSDT.push(bar(1784505720, 101), bar(1784505780, 102));
  snapshots.ETHUSDT.push(bar(1784505720, 201), bar(1784505780, 202));
  now = Date.parse('2026-07-20T00:03:05Z');
  await service.poll();
  assert.equal(service.health().state, 'INVALIDATED');
  assert.equal(evaluations, 1);
  assert.equal(errors.length, 1);
});

test('service refuses emission when actual executable attestations mismatch', async () => {
  const posted: unknown[] = [];
  const deps: ResearchShadowDependencies = {
    now: () => Date.parse('2026-07-20T00:03:10Z'),
    getBars: () => [bar(1784505660, 100), bar(1784505720, 101)],
    evaluate: () => true,
    postBar: async (value) => { posted.push(value); },
    postEvent: async (value) => { posted.push(value); },
  };
  const service = new ResearchShadowService(
    fixtureFamily(),
    { engineBundleHash: 'f'.repeat(64), shadowServiceHash: HASH.service },
    deps,
  );
  await service.initialize();
  await service.poll();
  assert.equal(service.health().state, 'ATTESTATION_MISMATCH');
  assert.deepEqual(posted, []);
});

test('VWAP families invalidate without a frozen cumulative seed', async () => {
  const family = fixtureFamily() as any;
  family.members[0].candidate.factor_instances.push('VWAP_ABOVE@0');
  family.members[0].factor_instances.push({
    instance_id: 'VWAP_ABOVE@0',
    factor_id: 'VWAP_ABOVE',
    parameter: 0,
    normalized_parameter: '0',
    factor_family: 'F_VWAP',
    thesis_family: 'FILTER',
    exclusion_group: 'VWAP',
    lookback_bars: 1440,
    required_symbol_roles: ['SELF'],
    direction: 'NONE',
    may_be_primary: false,
  });
  rehashFixture(family);
  const attempts: any[] = [];
  let fail = true;
  let barPosts = 0;
  let reads = 0;
  let evaluations = 0;
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => Date.parse('2026-07-20T00:03:10Z'),
      getBars: () => {
        reads += 1;
        return [bar(1784505660, 100), bar(1784505720, 101)];
      },
      evaluate: () => { evaluations += 1; return true; },
      postBar: async () => { barPosts += 1; },
      postEvent: async (payload) => {
        attempts.push(structuredClone(payload));
        if (fail) {
          fail = false;
          throw new Error('transient startup error POST failure');
        }
      },
    },
  );
  await service.initialize();
  assert.equal(service.health().state, 'INVALIDATION_PENDING');
  assert.equal(service.health().reason, 'CUMULATIVE_VWAP_SEED_UNAVAILABLE');
  assert.equal(attempts.length, 1);
  await service.poll();
  assert.equal(service.health().state, 'INVALIDATED');
  assert.equal(service.health().reason, 'CUMULATIVE_VWAP_SEED_UNAVAILABLE');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(attempts[0].event_type, 'ERROR');
  assert.equal(attempts[0].error_code, 'CUMULATIVE_VWAP_SEED_UNAVAILABLE');
  assert.equal(attempts[0].signal_bar_close_ms, null);
  assert.equal(attempts[0].candidate_id, family.members[0].candidate_id);
  assert.equal(barPosts, 0);
  assert.equal(reads, 0);
  assert.equal(evaluations, 0);
});

test('engine preparation failure is durably ACKed before invalidation', async () => {
  const family = fixtureFamily();
  const attempts: any[] = [];
  let failPost = true;
  let reads = 0;
  let evaluations = 0;
  let barPosts = 0;
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => Date.parse('2026-07-20T00:03:10Z'),
      prepare: async () => { throw new Error('unstable private exception text'); },
      getBars: () => { reads += 1; return []; },
      evaluate: () => { evaluations += 1; return false; },
      postBar: async () => { barPosts += 1; },
      postEvent: async (payload) => {
        attempts.push(structuredClone(payload));
        if (failPost) {
          failPost = false;
          throw new Error('transient startup error POST failure');
        }
      },
    },
  );

  await service.initialize();
  assert.equal(service.health().state, 'INVALIDATION_PENDING');
  assert.equal(service.health().reason, 'ENGINE_INITIALIZATION_FAILED');
  assert.equal(attempts.length, 1);
  await service.poll();
  assert.equal(service.health().state, 'INVALIDATED');
  assert.equal(service.health().reason, 'ENGINE_INITIALIZATION_FAILED');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(attempts[0].error_code, 'ENGINE_INITIALIZATION_FAILED');
  assert.equal(attempts[0].signal_bar_close_ms, null);
  assert.equal(JSON.stringify(attempts[0]).includes('private exception'), false);
  assert.equal(reads, 0);
  assert.equal(evaluations, 0);
  assert.equal(barPosts, 0);
});

test('configured but invalid family remains visibly failed in health', () => {
  const previous = process.env.FULL_REMINE_SHADOW_FAMILY;
  process.env.FULL_REMINE_SHADOW_FAMILY = '/definitely/missing/frozen-family.json';
  try {
    const failed = createResearchShadowServiceFromEnvironment();
    assert.equal(failed.health().enabled, true);
    assert.equal(failed.health().state, 'CONFIGURATION_ERROR');
  } finally {
    if (previous === undefined) delete process.env.FULL_REMINE_SHADOW_FAMILY;
    else process.env.FULL_REMINE_SHADOW_FAMILY = previous;
  }
});

test('startup watermarks history then emits each new final bar and next-open match once', async () => {
  const family = fixtureFamily();
  setLookback(family, 3);
  let now = Date.parse('2026-07-20T00:03:10Z');
  const snapshots: Record<string, ReturnType<typeof bar>[]> = {
    BTCUSDT: [bar(1784505660, 100), bar(1784505720, 101)],
    ETHUSDT: [bar(1784505660, 200), bar(1784505720, 201)],
  };
  const bars: any[] = [];
  const events: any[] = [];
  const evaluated: number[] = [];
  const deps: ResearchShadowDependencies = {
    now: () => now,
    getBars: (symbol) => snapshots[symbol],
    evaluate: (_member, _history, decisionIndex) => {
      evaluated.push(decisionIndex);
      return true;
    },
    postBar: async (value) => { bars.push(value); },
    postEvent: async (value) => { events.push(value); },
  };
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    deps,
  );
  await service.initialize();
  await service.poll();
  assert.equal(bars.length, 0);
  assert.equal(events.length, 0);

  snapshots.BTCUSDT.push(bar(1784505780, 102));
  snapshots.ETHUSDT.push(bar(1784505780, 202));
  snapshots.BTCUSDT.push(bar(1784505840, 103));
  snapshots.ETHUSDT.push(bar(1784505840, 203));
  now = Date.parse('2026-07-20T00:04:05Z');
  await service.poll();
  await service.poll();

  assert.equal(bars.length, 4);
  assert.equal(new Set(bars.map((value) => value.bar_id)).size, 4);
  assert.equal(events.length, 1);
  assert.equal(events[0].signal_bar_close_ms, 1784505840000);
  assert.equal(events[0].entry_bar_open_ms, 1784505840000);
  assert.equal(events[0].entry_price, 103);
  assert.equal(events[0].settlement_bar_close_ms, 1784506020000);
  assert.deepEqual(events[0].execution_contract, family.execution_contract);
  assert.deepEqual(evaluated, [2]);
});

test('cross-symbol candidates fail closed without the exact decision timestamp', async () => {
  const family = fixtureFamily() as any;
  family.members[0].required_symbols = ['BTCUSDT', 'ETHUSDT'];
  family.members[0].factor_instances[0].required_symbol_roles = ['SELF', 'OTHER'];
  rehashFixture(family);
  let now = Date.parse('2026-07-20T00:03:10Z');
  const snapshots: Record<string, ReturnType<typeof bar>[]> = {
    BTCUSDT: [bar(1784505660, 100), bar(1784505720, 101)],
    ETHUSDT: [bar(1784505660, 200), bar(1784505720, 201)],
  };
  let evaluations = 0;
  const events: unknown[] = [];
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => now,
      getBars: (symbol) => snapshots[symbol],
      evaluate: () => { evaluations += 1; return true; },
      postBar: async () => {},
      postEvent: async (value) => { events.push(value); },
    },
  );
  await service.initialize();
  snapshots.BTCUSDT.push(bar(1784505780, 102), bar(1784505840, 103));
  snapshots.ETHUSDT.push(bar(1784505840, 203));
  now = Date.parse('2026-07-20T00:04:05Z');
  await service.poll();
  assert.equal(evaluations, 0);
  assert.equal(events.length, 0);
});

test('retries stable bar and event payloads until ACK', async () => {
  const family = fixtureFamily();
  setLookback(family, 3);
  let now = Date.parse('2026-07-20T00:03:10Z');
  const snapshots: Record<string, ReturnType<typeof bar>[]> = {
    BTCUSDT: [bar(1784505660, 100), bar(1784505720, 101)],
    ETHUSDT: [bar(1784505660, 200), bar(1784505720, 201)],
  };
  const barAttempts: any[] = [];
  const eventAttempts: any[] = [];
  let failBar = true;
  let failEvent = true;
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => now,
      getBars: (symbol) => snapshots[symbol],
      evaluate: async () => true,
      postBar: async (payload) => {
        if (payload.symbol !== 'BTCUSDT') return;
        barAttempts.push(structuredClone(payload));
        if (failBar) {
          failBar = false;
          throw new Error('transient bar failure');
        }
      },
      postEvent: async (payload) => {
        eventAttempts.push(structuredClone(payload));
        if (failEvent) {
          failEvent = false;
          throw new Error('transient event failure');
        }
      },
    },
  );
  await service.initialize();
  snapshots.BTCUSDT.push(bar(1784505780, 102), bar(1784505840, 103));
  snapshots.ETHUSDT.push(bar(1784505780, 202), bar(1784505840, 203));
  now = Date.parse('2026-07-20T00:04:05Z');

  await service.poll();
  await service.poll();
  snapshots.BTCUSDT.splice(2);
  snapshots.ETHUSDT.splice(2);
  await service.poll();
  await service.poll();

  assert.equal(barAttempts.length, 3);
  assert.deepEqual(barAttempts[1], barAttempts[0]);
  assert.equal(eventAttempts.length, 2);
  assert.deepEqual(eventAttempts[1], eventAttempts[0]);
});

test('requires full contiguous frozen lookback before evaluation', async () => {
  const family = fixtureFamily();
  setLookback(family, 3);
  let now = Date.parse('2026-07-20T00:03:10Z');
  const snapshots: Record<string, ReturnType<typeof bar>[]> = {
    BTCUSDT: [bar(1784505720, 101)],
    ETHUSDT: [bar(1784505720, 201)],
  };
  let evaluations = 0;
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => now,
      getBars: (symbol) => snapshots[symbol],
      evaluate: async () => { evaluations += 1; return true; },
      postBar: async () => {},
      postEvent: async () => {},
    },
  );
  await service.initialize();
  snapshots.BTCUSDT.push(bar(1784505840, 103), bar(1784505900, 104));
  snapshots.ETHUSDT.push(bar(1784505840, 203), bar(1784505900, 204));
  now = Date.parse('2026-07-20T00:05:05Z');
  await service.poll();
  assert.equal(evaluations, 0);
});

test('emits cutoff bar but no source bars after cutoff', async () => {
  const family = fixtureFamily();
  const cutoff = Date.parse(family.assessment_cutoff_utc);
  let now = cutoff - 30_000;
  const snapshots: Record<string, ReturnType<typeof bar>[]> = {
    BTCUSDT: [bar(cutoff / 1000 - 120, 100)],
    ETHUSDT: [bar(cutoff / 1000 - 120, 200)],
  };
  const posted: any[] = [];
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => now,
      getBars: (symbol) => snapshots[symbol],
      evaluate: async () => false,
      postBar: async (payload) => { posted.push(payload); },
      postEvent: async () => {},
    },
  );
  await service.initialize();
  snapshots.BTCUSDT.push(
    bar(cutoff / 1000 - 60, 101),
    bar(cutoff / 1000, 102),
  );
  snapshots.ETHUSDT.push(
    bar(cutoff / 1000 - 60, 201),
    bar(cutoff / 1000, 202),
  );
  now = cutoff + 70_000;
  await service.poll();
  assert.deepEqual(
    posted.map((payload) => payload.close_ms),
    [cutoff, cutoff],
  );
});

test('accepts zero-flow bars and rejects out-of-range flow fields', async () => {
  const family = fixtureFamily();
  let now = Date.parse('2026-07-20T00:03:10Z');
  const zeroFlow = {
    ...bar(1784505780, 102),
    volume: 0,
    takerBuy: 0,
    tradeCount: 0,
  };
  const snapshots: Record<string, ReturnType<typeof bar>[]> = {
    BTCUSDT: [bar(1784505660, 100), bar(1784505720, 101)],
    ETHUSDT: [bar(1784505660, 200), bar(1784505720, 201)],
  };
  const posts: any[] = [];
  const service = new ResearchShadowService(
    family,
    { engineBundleHash: HASH.engine, shadowServiceHash: HASH.service },
    {
      now: () => now,
      getBars: (symbol) => snapshots[symbol],
      evaluate: async () => false,
      postBar: async (payload) => { posts.push(payload); },
      postEvent: async () => {},
    },
  );
  await service.initialize();
  snapshots.BTCUSDT.push(zeroFlow);
  snapshots.ETHUSDT.push(bar(1784505780, 202));
  now = Date.parse('2026-07-20T00:04:05Z');
  await service.poll();
  assert.equal(posts.some((payload) => payload.symbol === 'BTCUSDT'), true);

  snapshots.BTCUSDT.push({
    ...bar(1784505840, 103),
    volume: 1,
    takerBuy: 2,
    tradeCount: 0,
  });
  now = Date.parse('2026-07-20T00:05:05Z');
  await service.poll();
  assert.match(service.health().reason || '', /malformed/);
});
