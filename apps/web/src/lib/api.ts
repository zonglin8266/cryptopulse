export async function analyzeGridResults(req: { results: any[]; symbol: string; strategy: string }) {
  try {
    const res = await fetch(`${API_BASE}/api/lab/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    return await res.json();
  } catch (error) {
    console.error('AI分析请求异常:', error);
    return { success: false, error: String(error) };
  }
}

export async function runGridSearch(req: any) {
  try {
    const res = await fetch(`${API_BASE}/api/lab/grid-search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    return await res.json();
  } catch (error) {
    console.error('网格回测异常:', error);
    return { success: false, error: String(error) };
  }
}

/**
 * 智能挖掘 - 自动搜索符合条件的因子组合
 * 
 * 支持两种时间范围指定方式:
 * 1. startDate + endDate (YYYY-MM-DD) - 优先使用
 * 2. days - 从当前时间往前推
 */
export interface MiningRequest {
  symbol: string;
  days: number;
  startDate?: string;  // YYYY-MM-DD, 优先使用
  endDate?: string;    // YYYY-MM-DD, 优先使用
  holdBars?: number;   // 持仓K线数: 5/10/30/60 (对应5m/10m/30m/60m), 默认10
  factors: {
    id: string;
    params: { start: number; end: number; step: number };
  }[];
  target: {
    minWinRate: number;
    minSignals: number;
  };
}

// 单笔交易详情
export interface TradeDetail {
  entryTime: number;    // 开仓时间 (ms)
  entryPrice: number;   // 开仓价
  exitTime: number;     // 平仓时间 (ms)
  exitPrice: number;    // 平仓价
  direction: 'CALL' | 'PUT'; // 方向
  result: 'WIN' | 'LOSS';    // 结果
  pnl: number;          // 单笔盈亏
}

// 结构化因子 - 精确参数传递
export interface StructuredFactor {
  id: string;      // 因子ID，如 'PIN_SHORT', 'RSI_OVERBOUGHT'
  value: number;   // 因子参数值，如 2.5, 70
}

// 策略质量评分
export interface QualityMetrics {
  uniqueDays: number;        // 信号分布的独立天数
  daySpread: number;         // 天数覆盖率 (0-1)
  maxSignalsPerDay: number;  // 单日最大信号数
  maxConsecutiveLoss: number;  // 最大连败次数
  maxDrawdown: number;         // 最大回撤 (%)
  profitFactor: number;        // 盈亏比
  qualityScore: number;        // 综合评分 (0-100)
  flags: string[];             // 质量标签
}

// 辅助因子统计
export interface FilterStats {
  id: string;           // 因子 ID
  name: string;         // 因子名称
  value: number;        // 因子参数
  winRate: number;      // 胜率
  signals: number;      // 信号数
  isCommon: boolean;    // 是否是交集因子
}

export interface MiningResult {
  composition: string;
  params: Record<string, number>;
  paramsDesc: string;   // 参数描述
  factorCount: number;  // 因子数量: 1=单因子, 2=双因子, 3+=多因子
  structuredFactors?: StructuredFactor[];  // 结构化因子列表 - 精确参数
  
  // v6.0: 主因子 + 辅助因子
  primaryFactor?: StructuredFactor;       // 主因子 (必须满足)
  commonFilters?: StructuredFactor[];     // 交集因子 (所有高胜率策略都有)
  alternativeFilters?: StructuredFactor[][]; // 可选辅助因子组 (OR 逻辑)
  filterStats?: FilterStats[];            // 辅助因子统计
  
  holdBars?: number;   // 持仓K线数: 5/10/30/60 (对应5m/10m/30m/60m)
  regime?: string;     // 行情: BULLISH/BEARISH/SIDEWAYS
  session?: string;    // 时段: asia/europe/us/late
  quality?: QualityMetrics;  // 质量评估
  metrics: {
    signals: number;
    winRate: number;
    pnl: number;
    equityCurve?: number[];
  };
  trades: TradeDetail[]; // 交易详情列表
}

export async function runFactorMining(req: MiningRequest): Promise<{ success: boolean; data?: MiningResult[]; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/lab/mine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    return await res.json();
  } catch (error) {
    console.error('智能挖掘异常:', error);
    return { success: false, error: String(error) };
  }
}

/**
 * API 客户端 - 与后端通信
 */

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// 后端交易记录类型
export interface TradeRecord {
  id: string;
  timestamp: number;
  symbol: string;
  duration: '5m' | '10m' | '30m';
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
  source?: 'backtest' | 'realtime'; // 数据来源: 回测/实时预测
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
    by5m: { total: number; wins: number; winRate: number };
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
 * 删除单个交易
 */
export async function deleteTrade(id: string): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/api/trades/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    return data.success;
  } catch (error) {
    console.error('删除交易异常:', error);
    return false;
  }
}

/**
 * 批量删除交易
 */
export async function deleteTradesBatch(ids: string[]): Promise<{ success: boolean; deletedCount: number }> {
  try {
    const res = await fetch(`${API_BASE}/api/trades/delete-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    const data = await res.json();
    return { success: data.success, deletedCount: data.deletedCount || 0 };
  } catch (error) {
    console.error('批量删除交易异常:', error);
    return { success: false, deletedCount: 0 };
  }
}

/**
 * 清空所有交易
 */
export async function clearAllTrades(): Promise<{ success: boolean; deletedCount: number }> {
  try {
    const res = await fetch(`${API_BASE}/api/trades/clear/all?confirm=yes`, {
      method: 'DELETE',
    });
    const data = await res.json();
    return { success: data.success, deletedCount: data.deletedCount || 0 };
  } catch (error) {
    console.error('清空交易异常:', error);
    return { success: false, deletedCount: 0 };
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
// ============================================================
// 深度模拟 API
// ============================================================

/** 深度模拟交易记录 */
export interface DeepSimTrade {
  id: string;
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  direction: 'CALL' | 'PUT';
  result: 'WIN' | 'LOSS';
  pnl: number;
  indicators: {
    rsi: number | null;
    rsiChange?: number;  // RSI 变化
    bbPosition: 'above_upper' | 'below_lower' | 'middle';
    bbWidth: number;
    bbUpper: number;
    bbLower: number;
    priceVsBBMid?: number;  // 价格距离BB中轨%
    macdHist: number | null;
    mom5: number;
    mom10: number;
    cvd: number;
    atrPercent: number;
    volRatio: number;
    regime: string;
    session: string;
    // 扩展指标
    distToHigh?: number;    // 距离1小时高点%
    distToLow?: number;     // 距离1小时低点%
    willr?: number;         // Williams %R (willr 小写)
    stochK?: number;        // Stochastic %K
    adx?: number;           // ADX趋势强度
    cci?: number;           // CCI指标
    priceVsEma20?: number;  // 价格距离EMA20%
    upperWick?: number;     // 上影线占比%
    lowerWick?: number;     // 下影线占比%
    bodyRatio?: number;     // 实体占比%
  };
  aiDecision?: {
    approved: boolean;
    confidence: number;
    reason: string;
  };
  aiReview?: {
    summary: string;
    lessonsLearned: string;
    keyFactors: string[];
  };
}

/** 深度模拟结果 */
export interface DeepSimResult {
  strategy: string;
  trades: DeepSimTrade[];
  metrics: {
    total: number;
    wins: number;
    losses: number;
    winRate: number;
    pnl: number;
  };
}

/** 深度模拟策略 (从 Factor Lab 添加) */
export interface DeepSimStrategy {
  id: string;
  composition: string;
  symbol?: string;  // 币种: BTCUSDT / ETHUSDT
  direction?: 'long' | 'short';  // 做多/做空
  holdBars?: number;  // 持仓K线数: 5/10/30/60 (对应5m/10m/30m/60m)
  params?: Record<string, number>;  // 可选，策略库中的策略可能没有
  paramsDesc?: string;  // 参数描述，如 "RSI>70, 量比>1.5"
  factorCount?: number;  // 可选，策略库中的策略可能没有
  structuredFactors?: StructuredFactor[];  // 结构化因子列表 - 精确参数
  regime?: string;   // 策略的行情条件 (旧版单数): BULLISH/BEARISH/SIDEWAYS
  session?: string;  // 策略的时段条件 (旧版单数): 亚盘/欧盘/美盘/晚盘
  regimes?: string[];   // 允许的行情列表: ['SIDEWAYS', 'BULLISH', 'BEARISH']
  sessions?: string[];  // 允许的时段列表: ['asia', 'europe', 'us', 'late']
  metrics: {
    winRate: number;
    signals: number;
    pnl: number;
  };
  // AI 分析出的决策指令
  aiInstruction?: {
    lossFeatures: string[];
    winFeatures: string[];
    rejectConditions: string[];
    approveConditions: string[];
    summary: string;
    analyzedAt: number;  // 分析时间
  };
  // 回测结果 (批量回测后存储)
  backtestResult?: DeepSimResult;
  // 失败特征分析 (批量回测后存储)
  lossPatternResult?: LossPattern;
  // 回测时间
  backtestAt?: number;
}

/** 运行深度模拟 */
export async function runDeepSim(req: {
  symbol: string;
  startDate: string;
  endDate: string;
  strategy: DeepSimStrategy;
  holdBars?: number;
}): Promise<{ success: boolean; data?: DeepSimResult; error?: string }> {
  try {
    // 构建后端需要的格式
    // 优先级: structuredFactors > params (与后端 DeepSimService 一致)
    const strategyForBackend = {
      composition: req.strategy.composition,
      structuredFactors: req.strategy.structuredFactors || [],  // 优先传递结构化因子
      params: req.strategy.params || {},  // 旧版兼容
      factorCount: req.strategy.factorCount || 0,
      regimes: req.strategy.regimes || [],
      sessions: req.strategy.sessions || [],
      direction: req.strategy.direction,
    };
    
    // DEBUG: 调试日志
    console.log('[runDeepSim] 传递给后端:', {
      composition: req.strategy.composition?.slice(0, 50),
      structuredFactors: strategyForBackend.structuredFactors,
      regimes: strategyForBackend.regimes,
      sessions: strategyForBackend.sessions,
    });
    
    const res = await fetch(`${API_BASE}/api/deep-sim/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: req.symbol,
        startDate: req.startDate,
        endDate: req.endDate,
        strategy: strategyForBackend,
        holdBars: req.holdBars,
      }),
    });
    return await res.json();
  } catch (error) {
    console.error('深度模拟异常:', error);
    return { success: false, error: String(error) };
  }
}

/** 失败特征统计 - 包含原始交易数据 */
export interface LossPattern {
  totalTrades: number;
  winCount: number;
  lossCount: number;
  loss: {
    avgRsi: number;
    avgRsiChange: number;
    avgPriceVsBBMid: number;
    avgMom5: number;
    bearishRatio: number;
    sidewaysRatio: number;
  };
  win: {
    avgRsi: number;
    avgRsiChange: number;
    avgPriceVsBBMid: number;
    avgMom5: number;
    bearishRatio: number;
    sidewaysRatio: number;
  };
  keyDifferences: string[];
  // 原始交易数据
  tradesData?: {
    result: 'WIN' | 'LOSS';
    rsi: number;
    rsiChg: number;
    pos: number;
    mom: number;
    regime: string;
    session: string;
  }[];
  // AI 分析结果 - 失败特征总结
  aiAnalysis?: {
    lossFeatures: string[];     // AI 发现的失败特征
    winFeatures: string[];      // AI 发现的成功特征
    rejectConditions: string[]; // 拒绝条件
    approveConditions: string[]; // 批准条件
    summary: string;            // 总结
  };
  description: string;
}

/** 分析失败特征 - AI决策的前置条件 */
export async function analyzeLossPattern(
  trades: DeepSimTrade[], 
  strategyId?: string
): Promise<{ success: boolean; data?: LossPattern; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/deep-sim/analyze-loss-pattern`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trades, strategyId }),
    });
    return await res.json();
  } catch (error) {
    console.error('分析失败特征异常:', error);
    return { success: false, error: String(error) };
  }
}

/** 获取 AI 决策 - 需要先分析失败特征 */
export async function getAIDecision(req: {
  trade: DeepSimTrade;
  strategyId: string;
  strategyWinRate?: number;
  totalTrades?: number;
  lossPattern?: LossPattern;  // 失败特征 - 必要条件
}): Promise<{ success: boolean; data?: { approved: boolean; confidence: number; reason: string }; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/deep-sim/ai-decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    return await res.json();
  } catch (error) {
    console.error('AI决策异常:', error);
    return { success: false, error: String(error) };
  }
}

/** 获取 AI 复盘 */
export async function getAIReview(req: {
  trade: DeepSimTrade;
  strategyId?: string;       // 策略名称
  strategyWinRate?: number;  // 策略胜率
}): Promise<{ success: boolean; data?: { summary: string; lessonsLearned: string; keyFactors: string[] }; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/deep-sim/ai-review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    return await res.json();
  } catch (error) {
    console.error('AI复盘异常:', error);
    return { success: false, error: String(error) };
  }
}

/** 保存到 LanceDB */
export async function saveToLance(req: {
  trades: DeepSimTrade[];
  strategyId: string;
  duration: '5m' | '10m' | '30m' | '60m' | string;
}): Promise<{ success: boolean; data?: { saved: number; errors: string[] }; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/deep-sim/save-to-lance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    return await res.json();
  } catch (error) {
    console.error('保存到LanceDB异常:', error);
    return { success: false, error: String(error) };
  }
}

// ============================================================
// 合约回测 API
// ============================================================

/** 合约回测配置 */
export interface FuturesBacktestConfig {
  symbol: string;
  days: number;
  startDate?: string;  // YYYY-MM-DD
  endDate?: string;    // YYYY-MM-DD
  composition: string; // 策略组合字符串
  leverage: number;    // 杠杆倍数
  tpAtrMultiple: number;   // 止盈 ATR 倍数
  slAtrMultiple: number;   // 止损 ATR 倍数
  trailingEnabled: boolean; // 是否启用追踪止损
  trailingStartAtr: number; // 追踪启动 ATR 倍数
  trailingStepAtr: number;  // 追踪步长 ATR 倍数
  makerFee: number;    // 挂单费率
  takerFee: number;    // 吃单费率
  positionSize: number; // 每笔仓位 USDT
}

/** 合约回测交易记录 */
export interface FuturesBacktestTrade {
  entryTime: number;
  entryPrice: number;
  side: 'LONG' | 'SHORT';
  exitTime: number;
  exitPrice: number;
  exitReason: 'tp' | 'sl' | 'trailing' | 'timeout';
  pnl: number;
  pnlPercent: number;
  leverage: number;
  fees: number;
  duration: number;
  maxDrawdown: number;
  maxProfit: number;
}

/** 合约回测结果 */
export interface FuturesBacktestResult {
  composition: string;
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnl: number;
  avgPnl: number;
  avgWinPnl: number;
  avgLossPnl: number;
  profitFactor: number;
  maxDrawdown: number;
  avgDrawdown: number;
  sharpeRatio: number;
  avgDuration: number;
  trades: FuturesBacktestTrade[];
}

/** 运行合约回测 */
export async function runFuturesBacktest(
  config: FuturesBacktestConfig
): Promise<{ success: boolean; data?: FuturesBacktestResult; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/lab/futures-backtest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    return await res.json();
  } catch (error) {
    console.error('合约回测异常:', error);
    return { success: false, error: String(error) };
  }
}

/** 批量合约回测 */
export async function runFuturesBacktestBatch(
  configs: FuturesBacktestConfig[]
): Promise<{ success: boolean; data?: Partial<FuturesBacktestResult>[]; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/lab/futures-backtest-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ configs }),
    });
    return await res.json();
  } catch (error) {
    console.error('批量合约回测异常:', error);
    return { success: false, error: String(error) };
  }
}

// ============================================================
// 工具函数
// ============================================================

export function tradeRecordToSignal(trade: TradeRecord): import('@/types').Signal {
  // 从 direction 推断 SignalType
  const signalType = trade.direction.includes('CALL') ? 'CALL' : 'PUT';

  // duration 转换为分钟数
  const durationNum = parseInt(trade.duration) || 30;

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
    id: trade.id, // 用于删除操作
    type: signalType as import('@/types').SignalType,
    price: trade.entryPrice,
    time: trade.timestamp,
    reasons: trade.textSummary ? [trade.textSummary] : [],
    confidence: trade.aiDecision.confidence / 100, // 0-1 范围
    symbol: trade.symbol,
    timeframe: trade.duration.replace('m', '') + 'm', // 保持格式一致
    // 结果字段
    result: trade.result.toLowerCase() as 'pending' | 'win' | 'loss',
    exitPrice: trade.exitPrice || undefined, // 确保 null 也转为 undefined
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
    source: trade.source,  // 数据来源: backtest/realtime
  };
}

// ============================================================
// AI 配置 API
// ============================================================

/** AI 提供商类型 */
export type AIProvider = 'deepseek' | 'chatanywhere';

/** AI 单个模型配置 */
export interface AIModelConfig {
  provider: AIProvider;
  model: string;
}

/** AI 配置 (分离决策和分析模型) */
export interface AIConfig {
  decision: AIModelConfig;   // 决策模型
  analysis: AIModelConfig;   // 分析模型
  enabled: boolean;
  availableModels: Record<AIProvider, string[]>;
}

/** 获取当前 AI 配置 */
export async function getAIConfig(): Promise<{ success: boolean; data?: AIConfig; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/lab/ai-config`);
    return await res.json();
  } catch (error) {
    console.error('获取AI配置异常:', error);
    return { success: false, error: String(error) };
  }
}

/** 设置 AI 配置 (支持分开设置决策和分析模型) */
export async function setAIConfig(config: {
  decision?: AIModelConfig;
  analysis?: AIModelConfig;
}): Promise<{ success: boolean; data?: AIConfig; message?: string; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/lab/ai-config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    return await res.json();
  } catch (error) {
    console.error('设置AI配置异常:', error);
    return { success: false, error: String(error) };
  }
}

/** 获取可用模型列表 */
export async function getAvailableModels(): Promise<{ success: boolean; data?: Record<AIProvider, string[]>; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/lab/ai-models`);
    return await res.json();
  } catch (error) {
    console.error('获取模型列表异常:', error);
    return { success: false, error: String(error) };
  }
}

/** 测试 AI 连接 */
export async function testAIConnection(): Promise<{ success: boolean; message?: string; data?: { provider: AIProvider; model: string }; error?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/lab/ai-test`, {
      method: 'POST',
    });
    return await res.json();
  } catch (error) {
    console.error('AI连接测试异常:', error);
    return { success: false, error: String(error) };
  }
}
