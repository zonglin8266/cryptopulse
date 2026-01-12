/**
 * API 客户端 - 与后端通信
 */

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// 后端交易记录类型
export interface TradeRecord {
  id: string;
  timestamp: number;
  symbol: string;
  duration: '10m' | '30m';
  direction: 'CALL' | 'PUT';
  signalType: string;
  entryPrice: number;
  exitPrice: number | null;
  result: 'WIN' | 'LOSS' | 'PENDING';
  marketContext: {
    regime: string;
    rsi: number | null;
    cvd: number;
    bollingerPosition: string | null;
    price: number;
  };
  aiDecision: {
    approved: boolean;
    confidence: number;
    reason: string;
    similarCases: number;
    historicalWinRate: number;
  };
  aiReview: {
    summary: string;
    lessonsLearned: string;
    keyFactors: string[];
  } | null;
  textSummary: string;
  strategyId?: string; // 策略名称
  session?: string; // 交易时段: asia/europe/america
}

// 交易历史 API 响应
interface TradeHistoryResponse {
  success: boolean;
  count: number;
  trades: TradeRecord[];
  error?: string;
}

// 交易统计 API 响应
interface TradeStatsResponse {
  success: boolean;
  stats: {
    total: number;
    completed: number;
    pending: number;
    wins: number;
    losses: number;
    winRate: number;
    by10m: { total: number; wins: number; winRate: number };
    by30m: { total: number; wins: number; winRate: number };
  } | null;
  error?: string;
}

/**
 * 获取交易历史记录
 */
export async function fetchTradeHistory(
  limit: number = 50,
  result?: 'win' | 'loss' | 'pending'
): Promise<TradeRecord[]> {
  try {
    const params = new URLSearchParams({ limit: String(limit) });
    if (result) params.append('result', result);

    const res = await fetch(`${API_BASE}/api/trades/history?${params}`);
    const data: TradeHistoryResponse = await res.json();

    if (!data.success) {
      console.error('获取交易历史失败:', data.error);
      return [];
    }

    return data.trades;
  } catch (error) {
    console.error('获取交易历史异常:', error);
    return [];
  }
}

/**
 * 获取交易统计
 */
export async function fetchTradeStats(): Promise<TradeStatsResponse['stats']> {
  try {
    const res = await fetch(`${API_BASE}/api/trades/stats`);
    const data: TradeStatsResponse = await res.json();

    if (!data.success) {
      console.error('获取交易统计失败:', data.error);
      return null;
    }

    return data.stats;
  } catch (error) {
    console.error('获取交易统计异常:', error);
    return null;
  }
}

/**
 * 根据时间戳获取交易时段
 */
function getSessionFromTimestamp(timestamp: number): import('@/types').TradingSession {
  const date = new Date(timestamp);
  const utcHour = date.getUTCHours();
  
  // 亚盘: UTC 00:00 - 08:00 (北京 08:00 - 16:00)
  if (utcHour >= 0 && utcHour < 8) return 'asia';
  // 欧盘: UTC 08:00 - 13:00 (北京 16:00 - 21:00)
  if (utcHour >= 8 && utcHour < 13) return 'europe';
  // 美盘: UTC 13:00 - 22:00 (北京 21:00 - 06:00)
  if (utcHour >= 13 && utcHour < 22) return 'america';
  // 深夜: UTC 22:00 - 00:00
  return 'asia';
}

/**
 * 将后端 TradeRecord 转换为前端 Signal 格式
 */
export function tradeRecordToSignal(trade: TradeRecord): import('@/types').Signal {
  // 从 direction 推断 SignalType
  const signalType = trade.direction.includes('CALL') ? 'CALL' : 'PUT';

  // duration 转换为分钟数
  const durationNum = trade.duration === '10m' ? 10 : 30;

  // 计算 PnL (价差百分比)
  let pnl: number | undefined;
  if (trade.exitPrice && trade.entryPrice) {
    const diff = trade.exitPrice - trade.entryPrice;
    pnl = (diff / trade.entryPrice) * 100;
    // 对于 PUT 方向，价格下跌是盈利
    if (trade.direction === 'PUT') {
      pnl = -pnl;
    }
  }

  // 获取交易时段
  const session = (trade.session as import('@/types').TradingSession) || getSessionFromTimestamp(trade.timestamp);

  return {
    type: signalType as import('@/types').SignalType,
    price: trade.entryPrice,
    time: trade.timestamp,
    reasons: trade.textSummary ? [trade.textSummary] : [],
    confidence: trade.aiDecision.confidence / 100, // 0-1 范围
    symbol: trade.symbol,
    timeframe: trade.duration.replace('m', '') + 'm', // 保持格式一致
    // 结果字段
    result: trade.result.toLowerCase() as 'pending' | 'win' | 'loss',
    exitPrice: trade.exitPrice ?? undefined,
    exitTime: trade.exitPrice ? trade.timestamp + durationNum * 60 * 1000 : undefined,
    pnl,
    // AI 相关字段
    aiApproved: trade.aiDecision.approved,
    aiOpinion: trade.aiDecision.approved ? 'agree' : 'disagree',
    aiSummary: trade.aiReview?.summary || trade.aiDecision.reason,
    aiDecision: {
      approved: trade.aiDecision.approved,
      confidence: trade.aiDecision.confidence,
      reason: trade.aiDecision.reason,
      similarCases: trade.aiDecision.similarCases,
      historicalWinRate: trade.aiDecision.historicalWinRate,
    },
    aiReview: trade.aiReview ? {
      summary: trade.aiReview.summary,
      lessonsLearned: trade.aiReview.lessonsLearned,
      keyFactors: trade.aiReview.keyFactors,
    } : undefined,
    executed: trade.aiDecision.approved,
    duration: trade.duration, // 保持原始格式 '10m' | '30m'
    tradeId: trade.id,
    // 新增字段
    strategyId: trade.strategyId,
    session,
    regime: trade.marketContext.regime,
  };
}
