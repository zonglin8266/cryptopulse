import { promises as fs } from 'node:fs';
import { log } from '../utils/logger.js';
import type { Signal } from '../types/index.js';
import type { TradeDuration } from './TradeDecisionService.js';

export type HibtAutoSymbol = 'btc_usdt' | 'eth_usdt';
export type HibtAutoDirection = 1 | -1;

export interface HibtAutoOrderRequest {
  signalId: string;
  symbol: HibtAutoSymbol;
  direction: HibtAutoDirection;
  timeUnit: number;
  source: {
    symbol: string;
    signalType: string;
    strategyId?: string;
    timeframe: string;
    duration: string;
    signalTime: number;
    signalPrice: number;
  };
}

export interface HibtAutoOrderResult {
  skipped: boolean;
  reason?: string;
  success?: boolean;
  orderId?: string;
  state?: string;
  code?: string;
  unknown?: boolean;
}

const ALLOWED_DURATIONS = new Set([3, 5, 10, 15]);
const REQUEST_TIMEOUT_MS = 10_000;

function normalizeSymbol(symbol: string): HibtAutoSymbol {
  const normalized = symbol.toUpperCase();
  if (normalized === 'BTCUSDT') return 'btc_usdt';
  if (normalized === 'ETHUSDT') return 'eth_usdt';
  throw new Error(`unsupported HIBT symbol: ${symbol}`);
}

function normalizeDirection(type: string): HibtAutoDirection {
  if (type.includes('CALL')) return 1;
  if (type.includes('PUT')) return -1;
  throw new Error(`unsupported HIBT signal direction: ${type}`);
}

function normalizeDuration(duration: TradeDuration | string): number {
  const match = String(duration).trim().match(/^(\d+)m$/);
  const minutes = match ? Number(match[1]) : Number(duration);
  if (!Number.isInteger(minutes) || !ALLOWED_DURATIONS.has(minutes)) {
    throw new Error(`unsupported HIBT duration: ${duration}`);
  }
  return minutes;
}

export function buildHibtAutoOrderRequest(
  signal: Signal,
  duration: TradeDuration | string,
  signalPrice: number,
): HibtAutoOrderRequest {
  const timeUnit = normalizeDuration(duration);
  const strategyId = signal.strategyId || 'unknown';
  return {
    signalId: [
      signal.symbol,
      signal.timeframe,
      signal.time,
      strategyId,
      signal.type.includes('CALL') ? 'CALL' : signal.type.includes('PUT') ? 'PUT' : signal.type,
    ].join(':'),
    symbol: normalizeSymbol(signal.symbol),
    direction: normalizeDirection(signal.type),
    timeUnit,
    source: {
      symbol: signal.symbol,
      signalType: signal.type,
      strategyId: signal.strategyId,
      timeframe: signal.timeframe,
      duration: `${timeUnit}m`,
      signalTime: signal.time,
      signalPrice,
    },
  };
}

async function readSecret(filePath: string): Promise<string> {
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Secret is not a regular file: ${filePath}`);
  }
  const value = (await fs.readFile(filePath, 'utf8')).trim();
  if (!value) throw new Error(`Secret file is empty: ${filePath}`);
  return value;
}

async function autoOrderKey(): Promise<string | null> {
  const inline = process.env.HIBT_AUTO_ORDER_KEY?.trim();
  if (inline) return inline;
  const keyFile = process.env.HIBT_AUTO_ORDER_KEY_FILE?.trim();
  if (!keyFile) return null;
  return readSecret(keyFile);
}

function autoOrderUrl(): string | null {
  const raw = process.env.HIBT_AUTO_ORDER_URL?.trim();
  if (!raw) return null;
  const parsed = new URL(raw);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('HIBT_AUTO_ORDER_URL must be http(s)');
  }
  return parsed.href;
}

export class HibtAutoOrderClient {
  async submitAcceptedSignal(
    signal: Signal,
    duration: TradeDuration,
    signalPrice: number,
  ): Promise<HibtAutoOrderResult> {
    if (process.env.HIBT_AUTO_ORDER_ENABLED !== 'true') {
      return { skipped: true, reason: 'disabled' };
    }

    let request: HibtAutoOrderRequest;
    try {
      request = buildHibtAutoOrderRequest(signal, duration, signalPrice);
    } catch (error) {
      return {
        skipped: true,
        reason: error instanceof Error ? error.message : 'invalid signal',
      };
    }

    const [url, key] = await Promise.all([Promise.resolve(autoOrderUrl()), autoOrderKey()]);
    if (!url || !key) return { skipped: true, reason: 'not_configured' };

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok || !payload || payload.success !== true) {
      return {
        skipped: false,
        success: false,
        code: typeof payload?.code === 'string' ? payload.code : `HTTP_${response.status}`,
        reason: typeof payload?.error === 'string' ? payload.error : 'HIBT auto order failed',
        unknown: payload?.unknown === true,
      };
    }
    return {
      skipped: false,
      success: true,
      orderId: typeof payload.orderId === 'string' ? payload.orderId : undefined,
      state: typeof payload.state === 'string' ? payload.state : 'SUBMITTED',
    };
  }
}

export const hibtAutoOrderClient = new HibtAutoOrderClient();

export function logHibtAutoOrderResult(result: HibtAutoOrderResult): void {
  if (result.skipped) {
    log.info(`HIBT auto order skipped: ${result.reason || 'unknown'}`);
    return;
  }
  if (result.success) {
    log.info(`HIBT auto order submitted: ${result.orderId || result.state || 'submitted'}`);
    return;
  }
  log.warn('HIBT auto order failed', {
    code: result.code,
    reason: result.reason,
    unknown: result.unknown,
  });
}
