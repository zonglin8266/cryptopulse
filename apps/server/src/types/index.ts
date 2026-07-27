/**
 * CryptoPulse V3 - 类型定义
 * 
 * Tasks 8, 10, 11: Advanced Intelligence & Strategy Layer
 */

import type { Timeframe } from '../config/index.js';
import type { 
  MarketRegime, 
  RiskProfile, 
  ProfileAnalysis, 
  MultiProfileAnalysis 
} from '../config/strategy.js';

// 重新导出策略类型
export type { MarketRegime, RiskProfile, ProfileAnalysis, MultiProfileAnalysis };

// ============================================================
// 基础数据类型
// ============================================================

// K线数据
export interface Candle {
  time: number;    // 秒级时间戳
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  // v3 流数据 (可选; 历史=Binance Vision, 实时=OKX trades 分钟聚合)
  takerBuy?: number;    // 主动买量
  tradeCount?: number;  // 成交笔数
}

// CVD 数据
export interface CVDBar {
  time: number;       // 秒级时间戳
  value: number;      // 单根 K 线的 CVD
  cumulative: number; // 累计 CVD
}

// 布林带数据
export interface BollingerResult {
  lower: number;
  middle: number;
  upper: number;
  pb: number; // %B
}

// ============================================================
// 信号类型
// ============================================================

// 信号类型
export type SignalType = 'STRONG_CALL' | 'CALL' | 'NEUTRAL' | 'PUT' | 'STRONG_PUT';

// 交易信号
export interface SignalFactorSnapshot {
  sourceTimeframe: '1m';
  candleTime: number;
  rsi: number | null;
}

export interface SignalDecisionContext {
  timeframe: string;
  rsi: number | null;
  closedBarProvenance?: {
    sourceTimeframe: '1m';
    usedClosedBarTime: number;
    usedClosedBarIndex: number;
    closedBarsAvailable: number;
    ignoredFormingBarTime: number | null;
  };
}

export interface Signal {
  type: SignalType;
  price: number;
  time: number;
  reasons: string[];
  confidence: number;
  symbol: string;
  timeframe: string;
  // 新增字段 - 用于前端展示
  session?: string;      // 交易时段: asia/europe/us/late
  strategyId?: string;   // 策略ID
  strategyName?: string; // 策略名称
  regime?: string;       // 市场状态: BULLISH/BEARISH/SIDEWAYS (v4.0 简化为3种)
  factorSnapshot?: SignalFactorSnapshot;
  decisionContext?: SignalDecisionContext;
}

// ============================================================
// 交易所 API 数据类型 (内部统一格式)
// ============================================================

// 内部统一的 Trade 数据格式 (从 OKX/Binance 转换而来)
export interface AggTrade {
  e: 'aggTrade';
  E: number;          // 事件时间
  s: string;          // 交易对 (BTCUSDT 格式)
  a: number;          // 归集成交ID
  p: string;          // 价格
  q: string;          // 数量
  f: number;          // 首个成交ID
  l: number;          // 末次成交ID
  T: number;          // 成交时间 (毫秒)
  m: boolean;         // 是否买方是Maker (true=主动卖, false=主动买)
}

// 内部统一的 Kline 数据格式 (从 OKX/Binance 转换而来)
export interface KlineEvent {
  e: 'kline';
  E: number;
  s: string;
  k: {
    t: number;   // 开盘时间 (毫秒)
    T: number;   // 收盘时间 (毫秒)
    s: string;   // 交易对
    i: string;   // K线间隔
    o: string;   // 开盘价
    c: string;   // 收盘价
    h: string;   // 最高价
    l: string;   // 最低价
    v: string;   // 成交量
    x: boolean;  // K线是否完结
  };
}

// ============================================================
// OKX 原始数据类型 (用于 WebSocket 接收)
// ============================================================

// OKX Trades 原始数据
export interface OKXTrade {
  instId: string;     // 产品ID, 如 BTC-USDT-SWAP
  tradeId: string;    // 成交ID
  px: string;         // 成交价格
  sz: string;         // 成交数量
  side: 'buy' | 'sell'; // 方向
  ts: string;         // 成交时间 (毫秒字符串)
}

// OKX Candle 原始数据 (WebSocket 推送的数组格式)
// [时间戳, 开, 高, 低, 收, vol(cont), vol(ccy), vol(ccy报价), confirm]
export type OKXCandle = [
  string, // ts - 开盘时间
  string, // o - 开盘价
  string, // h - 最高价
  string, // l - 最低价
  string, // c - 收盘价
  string, // vol - 成交量(张)
  string, // volCcy - 成交量(币)
  string, // volCcyQuote - 成交量(计价币)
  string  // confirm - 0=未完结, 1=已完结
];

// OKX WebSocket 消息结构
export interface OKXWSMessage {
  arg: {
    channel: string;
    instId: string;
  };
  data: OKXTrade[] | OKXCandle[];
}

// ============================================================
// Task 4: Multi-Timeframe 类型定义
// ============================================================

/**
 * 单周期数据结构
 */
export interface TimeframeData {
  // K 线数据
  kline: Candle | null;
  
  // CVD 数据
  cvd: {
    value: number;           // 当前周期 CVD
    cumulative: number;      // 累计 CVD
    time: number;            // 时间戳
  };
  
  // 技术指标
  indicators: {
    rsi: number | null;
    bollinger: BollingerResult | null;
    ema50?: number | null;
  };
  
  // 信号
  signal: Signal | null;
  
  // 缓冲区长度
  buffers?: {
    price: number;
    cvd: number;
  };
}

/**
 * 多周期数据结构
 */
export type MultiTimeframeData = {
  [key in Timeframe]?: TimeframeData;
};

// ============================================================
// Task 4: WebSocket API 类型定义
// ============================================================

/**
 * WebSocket 消息类型
 */
export type WebSocketMessageType = 'UPDATE' | 'INIT' | 'SIGNAL' | 'ERROR';

/**
 * WebSocket 推送负载 - 双周期格式 (V2)
 * 每 250ms 推送一次
 */
export interface WebSocketPayload {
  type: WebSocketMessageType;
  timestamp: number;           // 服务器时间戳
  symbol?: string;             // 交易对 (可选)
  data: MultiTimeframeData;    // 双周期数据
  connection?: {
    connected: boolean;
    symbol: string;
    timeframes: Timeframe[];
  };
}

/**
 * 旧版单周期负载 (兼容)
 */
export interface LegacyWebSocketPayload {
  type: WebSocketMessageType;
  timestamp: number;
  data: {
    kline: Candle | null;
    cvd: {
      value: number;
      cumulative: number;
      time: number;
    };
    indicators: {
      rsi: number | null;
      bollinger: BollingerResult | null;
    };
    signal: Signal | null;
    connection: {
      symbol: string;
      timeframe: string;
      connected: boolean;
    };
  };
}

/**
 * 初始化数据负载 - 双周期
 */
export interface WebSocketInitPayload {
  type: 'INIT';
  timestamp: number;
  symbol: string;
  timeframes: Timeframe[];
  data: {
    [key in Timeframe]?: {
      klines: Candle[];
      cvd: CVDBar[];
    };
  };
  signals: Signal[];
}

// ============================================================
// Socket.IO 事件类型 (兼容旧代码)
// ============================================================

export interface ServerToClientEvents {
  init: (data: InitData) => void;
  tick: (data: TickData) => void;
  signal: (signal: Signal) => void;
  update: (data: WebSocketPayload) => void;  // 新增
}

export interface ClientToServerEvents {
  subscribe: (options: { symbol: string; timeframe?: string }) => void;
  unsubscribe: (symbol: string) => void;
}

export interface InitData {
  symbol?: string;              // 旧版单币种
  symbols?: string[];           // 多币种支持
  timeframe?: string;           // 旧版单周期
  timeframes?: Timeframe[];     // 新版多周期
  mode?: string;
  klines?: Candle[];
  cvd?: CVDBar[];
  data?: {
    [key in Timeframe]?: {
      klines: Candle[];
      cvd: CVDBar[];
    };
  };
  // 多币种数据: { BTCUSDT: { '1m': {...}, '5m': {...} }, ... }
  allSymbolsData?: Record<string, Record<string, { klines: any[]; cvd: any[] }>>;
  signals: Signal[];
}

export interface TickData {
  symbol: string;
  timeframe: string;
  kline: Candle | null;  // 可能为 null
  cvd: { value: number; cumulative: number };
  indicators: {
    rsi: number | null;
    bollinger: BollingerResult | null;
  };
  signal: Signal | null;
}

// ============================================================
// REST API 响应类型
// ============================================================

export interface HealthResponse {
  status: 'ok' | 'error';
  uptime: number;
  symbols: string[];  // 支持多币种
  timeframes: Timeframe[];
  mode: string;
  symbolsStatus?: Record<string, any>;  // 每个币种的状态
  buffers?: Record<Timeframe, { price: number; cvd: number }>;
  connection: {
    websocket: boolean;
    redis?: boolean;
  };
  redis?: {
    connected: boolean;
    keys?: number;
  };
}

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

// ============================================================
// Task 5 & 6: LLM 验证和胜率统计类型
// ============================================================

/**
 * LLM 验证结果
 */
export interface LLMVerification {
  approved: boolean;        // 是否批准
  confidence: number;       // 置信度 (0-100)
  reason: string;           // 理由
  processingTime: number;   // 处理时间 (ms)
  model: string;            // 使用的模型
}

/**
 * 带 AI 验证的信号 (增强版)
 */
export interface VerifiedSignal extends Signal {
  llmVerification?: LLMVerification;
  aiApproved: boolean;
}

/**
 * 追踪的信号状态
 */
export type TrackedSignalStatus = 'PENDING' | 'WIN' | 'LOSS' | 'EXPIRED';

/**
 * 追踪的信号 (用于胜率统计)
 */
export interface TrackedSignal {
  id: string;                    // 唯一 ID
  timestamp: number;             // 信号发出时间
  entryPrice: number;            // 入场价格
  direction: 'CALL' | 'PUT';     // 方向
  signalType: SignalType;        // 原始信号类型
  symbol: string;                // 交易对
  timeframe: string;             // 时间帧
  expireTime: number;            // 到期时间
  status: TrackedSignalStatus;   // 状态
  exitPrice?: number;            // 出场价格
  result?: 'WIN' | 'LOSS';       // 结果
  aiApproved?: boolean;          // AI 是否批准
  aiConfidence?: number;         // AI 置信度
  factorSnapshot?: SignalFactorSnapshot;
  decisionContext?: SignalDecisionContext;
}

/**
 * 时间帧统计数据
 */
export interface TimeframeStats {
  winRate24h: number;            // 24 小时胜率 (%)
  totalSignals: number;          // 总信号数
  wins: number;                  // 胜利次数
  losses: number;                // 失败次数
  pendingCount: number;          // 待结算数量
  lastUpdated: number;           // 最后更新时间
}

/**
 * 所有时间帧的统计
 */
export type PerformanceStats = {
  [key in Timeframe]?: TimeframeStats;
};

// ============================================================
// Tasks 8, 10, 11: 策略层类型定义
// ============================================================

/**
 * 策略信号输出 (单个风险档位)
 */
export interface StrategyOutput {
  signal: 'CALL' | 'PUT' | 'NEUTRAL';
  confidence: number;
}

/**
 * 多风险档位策略输出
 */
export interface StrategiesOutput {
  CONSERVATIVE: StrategyOutput;
  BALANCED: StrategyOutput;
  AGGRESSIVE: StrategyOutput;
}

/**
 * 市场状态信息 (用于前端显示红绿灯)
 */
export interface RegimeInfo {
  regime: MarketRegime;           // 当前市场状态
  confidence: number;             // 置信度
  reason: string;                 // 原因
  circuitBreakerActive: boolean;  // 熔断是否激活
  lastAnalysisTime: number;       // 上次分析时间
}

/**
 * 增强版 WebSocket 推送负载 (Tasks 8, 10, 11)
 */
export interface EnhancedWebSocketPayload {
  type: 'UPDATE';
  timestamp: number;
  symbol?: string;                       // 币种标识 (多币种支持)
  data: MultiTimeframeData;
  connection?: {
    connected: boolean;
    symbol: string;
    timeframes: Timeframe[];
  };
  // 新增字段
  marketRegime: MarketRegime;           // 市场状态 (BULLISH/BEARISH/SIDEWAYS/VOLATILE)
  regimeInfo?: RegimeInfo;              // 详细市场状态信息
  strategies: StrategiesOutput;         // 三种风险偏好的信号
  stats?: PerformanceStats;             // 胜率统计
}

// ============================================================
// 交易决策类型 (TradeDecisionService)
// ============================================================

/** 交易到期时长 */
export type TradeDuration = '3m' | '5m' | '10m' | '15m' | '30m';

/** 交易方向 */
export type TradeDirection = 'CALL' | 'PUT';

/** 市场上下文 */
export interface MarketContext {
  regime: string;
  rsi: number | null;
  cvd: number;
  bollingerPosition: 'above_upper' | 'below_lower' | 'middle' | null;
  price: number;
  priceChange1h?: number;
}

/** AI 决策结果 */
export interface AIDecision {
  approved: boolean;
  confidence: number;
  reason: string;
  similarCases: number;
  historicalWinRate: number;
}

/** AI 复盘结果 */
export interface AIReview {
  summary: string;
  lessonsLearned: string;
  keyFactors: string[];
}

/** 交易记录 */
export interface TradeRecord {
  id: string;
  timestamp: number;
  symbol: string;
  duration: TradeDuration;
  direction: TradeDirection;
  signalType: SignalType;
  entryPrice: number;
  exitPrice: number | null;
  result: 'WIN' | 'LOSS' | 'PENDING';
  marketContext: MarketContext;
  aiDecision: AIDecision;
  aiReview: AIReview | null;
  textSummary: string;
}
