export interface TrackedSignalLike {
  symbol: string;
  timeframe: string;
  signalType: string;
  entryPrice: number;
  timestamp: number;
  duration?: string;
  expireTime: number;
  result?: 'WIN' | 'LOSS';
  exitPrice?: number;
  aiApproved?: boolean;
  tradeId?: string;
  session?: string;
  strategyId?: string;
  regime?: string;
  reasons?: string[];
  factorSnapshot?: unknown;
  decisionContext?: unknown;
  aiDecision?: unknown;
  aiReview?: unknown;
}

export interface ClientSignalPayload {
  symbol: string;
  timeframe: string;
  type: string;
  price: number;
  time: number;
  duration: TrackedSignalLike['duration'];
  aiApproved: TrackedSignalLike['aiApproved'];
  tradeId: TrackedSignalLike['tradeId'];
  result?: 'win' | 'loss';
  exitPrice?: number;
  exitTime?: number;
  session?: string;
  strategyId?: string;
  regime?: string;
  reasons: string[];
  factorSnapshot?: TrackedSignalLike['factorSnapshot'];
  decisionContext?: TrackedSignalLike['decisionContext'];
  aiDecision?: TrackedSignalLike['aiDecision'];
  aiReview?: TrackedSignalLike['aiReview'];
}

export function trackedSignalToClientSignal(ts: TrackedSignalLike): ClientSignalPayload {
  return {
    symbol: ts.symbol,
    timeframe: ts.timeframe,
    type: ts.signalType,
    price: ts.entryPrice,
    time: ts.timestamp,
    duration: ts.duration,
    aiApproved: ts.aiApproved,
    tradeId: ts.tradeId,
    result: ts.result?.toLowerCase() as 'win' | 'loss' | undefined,
    exitPrice: ts.exitPrice,
    exitTime: ts.exitPrice ? ts.expireTime : undefined,
    session: ts.session,
    strategyId: ts.strategyId,
    regime: ts.regime,
    reasons: ts.reasons || [],
    factorSnapshot: ts.factorSnapshot,
    decisionContext: ts.decisionContext,
    aiDecision: ts.aiDecision,
    aiReview: ts.aiReview,
  };
}
