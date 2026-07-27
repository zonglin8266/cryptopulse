import { createHash } from 'node:crypto';

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number in shadow contract');
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  throw new Error(`unsupported shadow contract value: ${typeof value}`);
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function sha256Text(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function candidateVersionId(candidate: Record<string, unknown>): string {
  return sha256Text(canonicalJson(candidate));
}

export function shadowEventId(
  versionId: string,
  symbol: string,
  direction: 'CALL' | 'PUT',
  durationMin: number,
  decisionBarCloseMs: number,
): string {
  return sha256Text([
    versionId,
    symbol,
    direction,
    String(durationMin),
    String(decisionBarCloseMs),
  ].join('|'));
}

export function selectAllowlisted<T extends { id: string }>(
  strategies: T[],
  allowedIds: Set<string>,
): T[] {
  return strategies.filter((strategy) => allowedIds.has(strategy.id));
}

export function closedDecisionCandles<T extends { time: number }>(
  candles: T[],
  nowMs: number,
): T[] {
  return candles.filter((candle) => candle.time * 1000 + 60_000 <= nowMs);
}
