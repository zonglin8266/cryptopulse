import type { HibtDirection, HibtOrderInput, HibtSymbol } from './hibt';

const AUTO_SYMBOLS = new Set(['btc_usdt', 'eth_usdt']);
const AUTO_DIRECTIONS = new Set([1, -1]);
const AUTO_DURATIONS = new Set([3, 5, 10, 15]);
const CAPTCHA_FIELDS = ['lot_number', 'captcha_output', 'pass_token', 'gen_time'] as const;

export interface HibtAutoSignalSource {
  symbol: string;
  signalType: string;
  strategyId?: string;
  timeframe: string;
  duration: string;
  signalTime: number;
  signalPrice: number;
}

export interface HibtAutoSignalInput {
  signalId: string;
  order: HibtOrderInput;
  validate: Record<string, unknown> | null;
  source: HibtAutoSignalSource;
}

function ensureRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`invalid ${label}`);
  }
  return value as Record<string, unknown>;
}

export function captchaSupplied(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return CAPTCHA_FIELDS.every((field) => typeof record[field] === 'string' && record[field] !== '');
}

export function validateAutoSignalInput(value: unknown): HibtAutoSignalInput {
  const input = ensureRecord(value, 'auto signal');
  const signalId = typeof input.signalId === 'string' ? input.signalId.trim() : '';
  if (!signalId || signalId.length > 256) throw new Error('invalid signal id');

  const symbol = String(input.symbol || '') as HibtSymbol;
  if (!AUTO_SYMBOLS.has(symbol)) throw new Error('invalid symbol');

  const direction = Number(input.direction) as HibtDirection;
  if (!AUTO_DIRECTIONS.has(direction)) throw new Error('invalid direction');

  const timeUnit = Number(input.timeUnit);
  if (!Number.isInteger(timeUnit) || !AUTO_DURATIONS.has(timeUnit)) {
    throw new Error('invalid duration');
  }

  const source = ensureRecord(input.source, 'source');
  const signalTime = Number(source.signalTime);
  const signalPrice = Number(source.signalPrice);
  if (!Number.isFinite(signalTime) || !Number.isFinite(signalPrice)) {
    throw new Error('invalid source');
  }

  return {
    signalId,
    order: { symbol, direction, timeUnit },
    validate: captchaSupplied(input.validate) ? input.validate as Record<string, unknown> : null,
    source: {
      symbol: String(source.symbol || ''),
      signalType: String(source.signalType || ''),
      strategyId: typeof source.strategyId === 'string' ? source.strategyId : undefined,
      timeframe: String(source.timeframe || ''),
      duration: String(source.duration || ''),
      signalTime,
      signalPrice,
    },
  };
}
