// K线数据
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// CVD 数据
export interface CVDBar {
  time: number;
  value: number;
  cumulative: number;
}

// 布林带
export interface BollingerResult {
  lower: number;
  middle: number;
  upper: number;
  pb: number;
}

// 信号类型
export type SignalType = 'STRONG_CALL' | 'CALL' | 'NEUTRAL' | 'PUT' | 'STRONG_PUT';

// 信号结果状态
export type SignalResult = 'pending' | 'win' | 'loss' | 'expired';

// 交易时段 (后端发送: asia/europe/us/late, 回测数据: america)
export type TradingSession = 'asia' | 'europe' | 'us' | 'america' | 'late' | 'unknown';

// 交易信号
export interface Signal {
  id?: string; // 用于删除操作
  type: SignalType;
  price: number;
  time: number;
  reasons: string[];
  confidence: number;
  symbol: string;
  timeframe: string;
  // 信号结果追踪
  result?: SignalResult;
  exitPrice?: number;
  exitTime?: number;
  pnl?: number; // 盈亏百分比
  // AI 分析扩展
  aiOpinion?: 'agree' | 'disagree' | 'neutral'; // AI 看法
  aiSummary?: string; // AI 总结
  executed?: boolean; // 是否执行
  // 二元期权相关
  duration?: '5m' | '10m' | '30m' | number; // 到期时间
  durationMs?: number; // 到期时间(毫秒)
  expiresAt?: number; // 到期时间戳 (time + durationMs)
  displayExpiresAt?: number; // 显示过期时间戳 (time + 30秒)
  aiApproved?: boolean; // AI 是否批准
  aiDecision?: {
    approved: boolean;
    confidence: number;
    reason: string;
    similarCases?: number;
    historicalWinRate?: number;
  };
  aiReview?: {
    summary: string;
    lessonsLearned: string;
    keyFactors?: string[];
  }; // AI 复盘分析
  tradeId?: string;
  // 新增字段
  strategyId?: string; // 策略ID/名称
  session?: TradingSession; // 交易时段
  regime?: string; // 行情: BULLISH/BEARISH/SIDEWAYS
  source?: 'backtest' | 'realtime'; // 数据来源: 回测/实时预测
}

// AI 分析结果
export interface AIAnalysis {
  regime: string;
  confidence: number;
  summary: string;
  trend1h: string;
  trend4h: string;
  keyLevels: {
    support: number[];
    resistance: number[];
  };
  recommendation: string;
  updatedAt: number;
}

// 回测统计
export interface BacktestStats {
  totalSignals: number;
  winCount: number;
  lossCount: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;
  profitFactor: number;
  maxDrawdown: number;
  todaySignals: number;
  todayWinRate: number;
  streak: number; // 连胜/连亏
}

// Socket 事件
export interface InitData {
  symbol: string;
  timeframe: string;
  klines: Candle[];
  cvd: CVDBar[];
  signals: Signal[];
}

export interface TickData {
  symbol: string;
  timeframe: string;
  kline: Candle;
  cvd: { value: number; cumulative: number };
  indicators: {
    rsi: number | null;
    bollinger: BollingerResult | null;
  };
  signal: Signal | null;
}

// API 响应
export interface HistoryResponse {
  symbol: string;
  timeframe: string;
  klines: Candle[];
  cvd: CVDBar[];
  indicators: {
    rsi: number[];
    bollinger: BollingerResult[];
  };
}
