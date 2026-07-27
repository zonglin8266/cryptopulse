import assert from 'node:assert/strict';
import test from 'node:test';

import { trackedSignalToClientSignal } from './signalPayload.js';

test('maps tracked signals to client payloads without dropping classification fields', () => {
  const payload = trackedSignalToClientSignal({
    id: 'BTCUSDT-5m-1700000000000',
    symbol: 'BTCUSDT',
    timeframe: '5m',
    signalType: 'PUT',
    direction: 'PUT',
    entryPrice: 65000,
    timestamp: 1_700_000_000_000,
    duration: '5m',
    expireTime: 1_700_000_300_000,
    status: 'WIN',
    result: 'WIN',
    exitPrice: 64900,
    aiApproved: true,
    tradeId: 'trade-1',
    session: 'asia',
    strategyId: 'ngwatch_btc5_abc123',
    regime: 'SIDEWAYS',
    reasons: ['watchlist signal'],
    factorSnapshot: { factors: [] },
    decisionContext: { strategyId: 'ngwatch_btc5_abc123' },
    aiDecision: {
      approved: true,
      confidence: 78,
      reason: 'ok',
      similarCases: 12,
      historicalWinRate: 61,
    },
    aiReview: {
      summary: 'won',
      lessonsLearned: 'hold',
      keyFactors: ['flow'],
    },
  } as any);

  assert.deepEqual(payload, {
    symbol: 'BTCUSDT',
    timeframe: '5m',
    type: 'PUT',
    price: 65000,
    time: 1_700_000_000_000,
    duration: '5m',
    aiApproved: true,
    tradeId: 'trade-1',
    result: 'win',
    exitPrice: 64900,
    exitTime: 1_700_000_300_000,
    session: 'asia',
    strategyId: 'ngwatch_btc5_abc123',
    regime: 'SIDEWAYS',
    reasons: ['watchlist signal'],
    factorSnapshot: { factors: [] },
    decisionContext: { strategyId: 'ngwatch_btc5_abc123' },
    aiDecision: {
      approved: true,
      confidence: 78,
      reason: 'ok',
      similarCases: 12,
      historicalWinRate: 61,
    },
    aiReview: {
      summary: 'won',
      lessonsLearned: 'hold',
      keyFactors: ['flow'],
    },
  });
});
