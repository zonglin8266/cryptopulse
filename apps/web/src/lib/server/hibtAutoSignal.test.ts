import assert from 'node:assert/strict';
import test from 'node:test';

import {
  captchaSupplied,
  validateAutoSignalInput,
} from './hibtAutoSignal.js';

const base = {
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
};

test('validates a HIBT auto signal request', () => {
  assert.deepEqual(validateAutoSignalInput(base), {
    signalId: base.signalId,
    order: {
      symbol: 'eth_usdt',
      direction: -1,
      timeUnit: 5,
    },
    validate: null,
    source: base.source,
  });
});

test('rejects unsupported auto signal values', () => {
  assert.throws(() => validateAutoSignalInput({ ...base, symbol: 'ltc_usdt' }), /symbol/);
  assert.throws(() => validateAutoSignalInput({ ...base, direction: 0 }), /direction/);
  assert.throws(() => validateAutoSignalInput({ ...base, timeUnit: 30 }), /duration/);
  assert.throws(() => validateAutoSignalInput({ ...base, signalId: '' }), /signal id/);
});

test('detects whether GeeTest validation is supplied', () => {
  assert.equal(captchaSupplied(null), false);
  assert.equal(captchaSupplied({ lot_number: 'x' }), false);
  assert.equal(captchaSupplied({
    lot_number: 'l',
    captcha_output: 'o',
    pass_token: 'p',
    gen_time: 'g',
  }), true);
});
