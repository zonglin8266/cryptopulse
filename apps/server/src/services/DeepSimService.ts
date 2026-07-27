/**
 * DeepSimService - 深度模拟服务
 * 
 * 功能:
 * 1. 对策略进行详细回测，返回每笔交易的完整技术指标
 * 2. 复用 TradeDecisionService 的 AI 决策和复盘逻辑
 * 3. 支持将交易记录存入 LanceDB
 * 
 * 重要: 使用统一的 StrategyEngine 确保与智能挖掘一致
 */

import { klineSqliteService } from './KlineSqliteService.js';
import { TradeDecisionService, type MarketContext, type AIDecision, type AIReview, type TradeDuration, type TradeDirection } from './TradeDecisionService.js';
import { strategyEngine, type Candle, type StrategyContext } from './StrategyEngine.js';
import { log } from '../utils/logger.js';
import Database from 'better-sqlite3';
import path from 'path';

// ============================================================
// 类型定义
// ============================================================

// Candle 类型从 StrategyEngine 导入
type Regime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
type Session = 'asia' | 'europe' | 'us' | 'late';

/** 结构化因子 */
interface StructuredFactor {
  id: string;
  value: number;
}

/** 深度模拟请求 */
export interface DeepSimRequest {
  symbol: string;
  startDate: string;  // YYYY-MM-DD
  endDate: string;    // YYYY-MM-DD
  strategy: {
    composition: string;  // 策略组合名称
    params?: Record<string, number>;  // 旧版参数格式
    structuredFactors?: StructuredFactor[];  // 新版结构化因子 (与实时触发一致)
    factorCount?: number;
    regimes?: string[];   // 允许的行情 ['SIDEWAYS', 'BULLISH', 'BEARISH']
    sessions?: string[];  // 允许的时段 ['asia', 'europe', 'us', 'late']
    direction?: 'long' | 'short';  // 做多/做空
  };
  holdBars?: number;  // 持仓 K线数，默认 10
}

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
  // 技术指标
  indicators: {
    rsi: number | null;
    bbPosition: 'above_upper' | 'below_lower' | 'middle';
    bbWidth: number;
    bbUpper: number;
    bbLower: number;
    macdHist: number | null;
    mom5: number;
    mom10: number;
    cvd: number;
    atrPercent: number;
    volRatio: number;
    regime: string;
    session: string;
  // 价格行为上下文 - 帮助 AI 判断
    rsiPrev?: number | null;     // 前一根 K线的 RSI
    rsiChange?: number;          // RSI 变化 (当前 - 前一根)
    priceVsBBMid?: number;       // 价格距离 BB 中轨的百分比
    recentHigh3?: number;        // 最近 3 根 K 线的最高价
    recentLow3?: number;         // 最近 3 根 K 线的最低价
    candlePattern?: string;      // K线形态 (doji/hammer/engulf)
    // 1小时高低点 (支撑/阻力)
    dayHigh?: number;            // 1h内最高价
    dayLow?: number;             // 1h内最低价
    distToHigh?: number;         // 距1h高% (正=在高点下方)
    distToLow?: number;          // 距1h低% (正=在低点上方)
    // 更多技术指标
    willr?: number;              // Williams %R (-100~0)
    stochK?: number;             // Stochastic %K
    stochD?: number;             // Stochastic %D
    adx?: number;                // ADX趋势强度
    cci?: number;                // CCI
    ema9?: number;               // EMA9
    ema20?: number;              // EMA20
    priceVsEma20?: number;       // 价格距离EMA20%
    // K线形态详细
    upperWick?: number;          // 上影线比例%
    lowerWick?: number;          // 下影线比例%
    bodyRatio?: number;          // 实体占比%
    // 策略因子的实际值
    factorValues?: Record<string, number>;  // 如 { NEAR_HIGH: 0.3, EMA_ABOVE: 0.05 }
  };
  // AI 结果 (可选，调用 AI 后填充)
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

/** 失败特征统计 - 包含原始交易数据和AI分析 */
export interface LossPattern {
  // 基础统计
  totalTrades: number;
  winCount: number;
  lossCount: number;
  
  // 统计数据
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
  description: string;
  
  // 原始交易数据 (包含所有指标)
  tradesData?: {
    result: 'WIN' | 'LOSS';
    dir: string;      // C=CALL, P=PUT
    price: number;    // 开仓价
    rsi: number;
    rsiChg: number;
    pos: number;      // 价格位置 (vs BB中轨)
    mom5: number;     // 5期动量
    mom10: number;    // 10期动量
    bbWidth: number;  // BB宽度
    atr: number;      // ATR%
    volRatio: number; // 成交量比
    macd: number;     // MACD柱
    distHigh: number; // 距1h高%
    distLow: number;  // 距1h低%
    willr: number;    // Williams%R
    stochK: number;   // Stochastic K
    adx: number;      // ADX
    cci: number;      // CCI
    vsEma: number;    // vs EMA20%
    upWick: number;   // 上影线%
    dnWick: number;   // 下影线%
    body: number;     // 实体%
    pattern: string;  // d/s/n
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
}

/** AI 决策请求 */
export interface AIDecisionRequest {
  trade: DeepSimTrade;
  strategyId: string;
  strategyWinRate?: number;  // 策略历史胜率
  totalTrades?: number;      // 总交易数
  lossPattern?: LossPattern; // 失败特征统计
  duration?: TradeDuration;  // 持仓周期: '5m' | '10m' | '30m', 默认 '10m'
}

/** AI 复盘请求 */
export interface AIReviewRequest {
  trade: DeepSimTrade;
  strategyId?: string;       // 策略名称
  strategyWinRate?: number;  // 策略胜率
  duration?: TradeDuration;  // 持仓周期: '5m' | '10m' | '30m', 默认 '10m'
}

/** LanceDB 保存请求 */
export interface SaveToLanceRequest {
  trades: DeepSimTrade[];
  strategyId: string;
  duration: TradeDuration;
}

// ============================================================
// 内部 Context 类型
// ============================================================
interface Context {
  closes: number[];
  highs: number[];
  lows: number[];
  volumes: number[];
  opens: number[];
  times: number[];
  indicators: Record<string, any[]>;
}

// ============================================================
// DeepSimService 实现
// ============================================================

export class DeepSimService {
  private static instance: DeepSimService;
  private tradeDecisionService: TradeDecisionService;
  private regimeCacheDb: Database.Database | null = null;

  private constructor() {
    this.tradeDecisionService = TradeDecisionService.getInstance();
    this.initRegimeCacheDb();
    log.info('[DeepSim] DeepSimService initialized (using SQLite regime cache)');
  }
  
  /**
   * 初始化 SQLite 行情缓存数据库连接
   */
  private initRegimeCacheDb(): void {
    const possiblePaths = [
      '/app/regime-data/regime_cache.db',
      path.join(process.cwd(), 'apps/regime-service/data/regime_cache.db'),
    ];
    
    for (const dbPath of possiblePaths) {
      try {
        this.regimeCacheDb = new Database(dbPath, { readonly: true });
        log.info(`[DeepSim] Connected to regime cache: ${dbPath}`);
        return;
      } catch (e) {
        // 尝试下一个路径
      }
    }
    log.warn('[DeepSim] Could not connect to regime cache database, will use calculated regime');
  }
  
  /**
   * 批量读取时间范围内的所有行情数据，返回 Map<timestamp, regime>
   */
  private getRegimeMap(symbol: string, startTimeSec: number, endTimeSec: number): Map<number, Regime> {
    const regimeMap = new Map<number, Regime>();
    if (!this.regimeCacheDb) return regimeMap;
    
    try {
      const stmt = this.regimeCacheDb.prepare(`
        SELECT timestamp, regime FROM regime_cache 
        WHERE symbol = ? AND timestamp >= ? AND timestamp <= ?
        ORDER BY timestamp ASC
      `);
      const rows = stmt.all(symbol, startTimeSec, endTimeSec) as any[];
      for (const row of rows) {
        regimeMap.set(row.timestamp, row.regime as Regime);
      }
      log.info(`[DeepSim] Loaded ${regimeMap.size} regime records from cache`);
    } catch (e: any) {
      log.warn(`[DeepSim] Failed to load regime cache: ${e.message}`);
    }
    return regimeMap;
  }

  static getInstance(): DeepSimService {
    if (!DeepSimService.instance) {
      DeepSimService.instance = new DeepSimService();
    }
    return DeepSimService.instance;
  }

  // ============================================================
  // 公开方法
  // ============================================================

  /**
   * 运行深度模拟 - 使用统一的 StrategyEngine
   * 
   * 重要: 使用指定的日期范围，而不是"当前时间往前推"
   * 这样才能与前端显示的日期匹配
   * 
   * 关键修复 (2026-01-18):
   * NEAR_HIGH/NEAR_LOW 因子需要 1440 根 K线计算 24h 高低点
   * 必须额外加载预热数据，否则会产生错误信号
   */
  async run(req: DeepSimRequest): Promise<DeepSimResult> {
    const { symbol, startDate, endDate, strategy, holdBars = 10 } = req;

    // 1. 解析日期 - 使用指定的日期范围
    const startDateObj = new Date(startDate + 'T00:00:00Z');
    const endDateObj = new Date(endDate + 'T23:59:59Z');
    const startTime = Math.floor(startDateObj.getTime() / 1000);
    const endTime = Math.floor(endDateObj.getTime() / 1000);
    const days = Math.ceil((endTime - startTime) / (24 * 3600));

    // 预热数据量: 1440 根 1m K线 (24小时) + 50 根指标计算预热
    const WARMUP_BARS = 1440 + 50;
    const warmupStartTime = startTime - (WARMUP_BARS * 60);  // 每根 K线 60 秒

    log.info(`[DeepSim] Running ${strategy.composition}, range=${startDate}~${endDate}, days=${days}`);
    log.info(`[DeepSim] Loading warmup data from ${new Date(warmupStartTime * 1000).toISOString()}`);

    // 2. 加载 K线数据 (包含预热期) - KlineSqliteService 使用 BTCUSDT 格式
    const rawCandles = klineSqliteService.getKlinesByTimeRange(symbol, warmupStartTime, endTime);
    if (rawCandles.length === 0) {
      throw new Error(`No data found for ${symbol}`);
    }
    const candles: Candle[] = rawCandles.map(c => ({ ...c, time: c.time * 1000 }));
    
    // 记录用户实际请求的开始时间 (毫秒)
    const userStartTimeMs = startTime * 1000;

    // 3. 使用 StrategyEngine 构建 Context
    const ctx = strategyEngine.buildContext(candles);
    
    // 4. 从 SQLite 缓存读取行情数据，覆盖 StrategyEngine 计算的值
    // 这样确保与智能挖掘、实时触发使用相同的行情数据
    const okxSymbol = symbol === 'BTCUSDT' ? 'BTC-USDT-SWAP' : 'ETH-USDT-SWAP';
    const regimeCache = this.getRegimeMap(okxSymbol, startTime, endTime);
    
    if (regimeCache.size > 0) {
      // 用 SQLite 缓存的行情覆盖 context 中的 regime
      for (let i = 0; i < candles.length; i++) {
        const candleTimeSec = Math.floor(candles[i].time / 1000);
        // 找到最近的行情记录 (小于等于当前时间)
        let regime: Regime = 'SIDEWAYS';
        for (const [ts, r] of regimeCache) {
          if (ts <= candleTimeSec) {
            regime = r;
          } else {
            break;
          }
        }
        ctx.indicators['regime'][i] = regime;
      }
      log.info(`[DeepSim] Using SQLite regime cache (${regimeCache.size} records)`);
    } else {
      log.warn(`[DeepSim] No regime cache found, using calculated regime`);
    }

    // 4. 构建信号函数
    // 优先使用 strategy.params (精确参数)，如果没有则回退到 parseStrategy
    let signalFn: (i: number) => number;
    
    // 获取策略的行情和时段过滤条件 - 优先使用策略对象的字段
    const allowedRegimes = strategy.regimes || [];
    const allowedSessions = strategy.sessions || [];
    
    log.info(`[DeepSim] Strategy filter - regimes: ${JSON.stringify(allowedRegimes)}, sessions: ${JSON.stringify(allowedSessions)}`);
    
    // 时段转换函数 - 与实时触发一致 (UTC时间)
    const getSessionFromTime = (timeMs: number): Session => {
      const utcHour = new Date(timeMs).getUTCHours();
      if (utcHour >= 0 && utcHour < 8) return 'asia';
      if (utcHour >= 8 && utcHour < 13) return 'europe';  // 注意: 8-13是欧盘
      if (utcHour >= 13 && utcHour < 21) return 'us';     // 13-21是美盘
      return 'late';
    };
    
    // 优先级: structuredFactors > params > parseStrategy
    const hasStructuredFactors = strategy.structuredFactors && strategy.structuredFactors.length > 0;
    const hasParams = strategy.params && Object.keys(strategy.params).length > 0;
    
    if (hasStructuredFactors) {
      // 使用 structuredFactors (与实时触发一致)
      const factorLib = strategyEngine.getFactorLibrary(ctx);
      const structuredFactors = strategy.structuredFactors!;
      
      log.info(`[DeepSim] Using structuredFactors: ${JSON.stringify(structuredFactors)}`);
      
      // DEBUG: 检查因子触发情况
      const hasBBLower = structuredFactors.some(sf => sf.id === 'BB_LOWER');
      const hasVolSpike = structuredFactors.some(sf => sf.id === 'VOL_SPIKE');
      if (hasBBLower || hasVolSpike) {
        let bbLowerCount = 0, volSpikeCount = 0, bothCount = 0;
        const volSpikeVal = structuredFactors.find(sf => sf.id === 'VOL_SPIKE')?.value || 2.5;
        
        for (let i = 50; i < ctx.closes.length; i++) {
          const close = ctx.closes[i];
          const bbLower = ctx.indicators['bb_lower'][i];
          const isBBLower = close < bbLower;
          
          // 计算放量
          const avgVol = ctx.volumes.slice(i-20, i).reduce((a,b) => a+b, 0) / 20;
          const isVolSpike = ctx.volumes[i] > avgVol * volSpikeVal;
          
          if (isBBLower) bbLowerCount++;
          if (isVolSpike) volSpikeCount++;
          if (isBBLower && isVolSpike) bothCount++;
        }
        log.info(`[DeepSim DEBUG] BB_LOWER: ${bbLowerCount}, VOL_SPIKE(${volSpikeVal}): ${volSpikeCount}, BOTH: ${bothCount}`);
        
        // 检查行情和时段过滤后的情况
        let filteredBothCount = 0;
        let afterStartCount = 0;
        const matchTimes: string[] = [];
        for (let i = 50; i < ctx.closes.length; i++) {
          const close = ctx.closes[i];
          const bbLower = ctx.indicators['bb_lower'][i];
          const isBBLower = close < bbLower;
          const avgVol = ctx.volumes.slice(i-20, i).reduce((a,b) => a+b, 0) / 20;
          const isVolSpike = ctx.volumes[i] > avgVol * volSpikeVal;
          
          if (isBBLower && isVolSpike) {
            // 检查行情
            const regime = ctx.indicators['regime'][i];
            const session = getSessionFromTime(ctx.times[i]);
            const regimeOk = allowedRegimes.length === 0 || allowedRegimes.includes(regime);
            const sessionOk = allowedSessions.length === 0 || allowedSessions.includes(session);
            if (regimeOk && sessionOk) {
              filteredBothCount++;
              const timeStr = new Date(ctx.times[i]).toISOString().slice(0, 19);
              // 检查是否在 userStartTimeMs 之后
              if (ctx.times[i] >= userStartTimeMs) {
                afterStartCount++;
                matchTimes.push(timeStr);
              }
            }
          }
        }
        log.info(`[DeepSim DEBUG] After regime/session filter: ${filteredBothCount}, After userStartTime: ${afterStartCount}`);
        log.info(`[DeepSim DEBUG] userStartTimeMs=${new Date(userStartTimeMs).toISOString()}, matches: ${matchTimes.slice(0, 10).join(', ')}`);
        if (afterStartCount === 0 && filteredBothCount > 0) {
          log.info(`[DeepSim DEBUG] All ${filteredBothCount} matches are BEFORE userStartTime!`);
        }
        
        // 检查 02:27 UTC 的具体数据
        const target0227 = new Date('2026-01-21T02:27:00Z').getTime();
        for (let i = 0; i < ctx.times.length; i++) {
          if (Math.abs(ctx.times[i] - target0227) < 60000) {  // 允许1分钟误差
            const close = ctx.closes[i];
            const bbLower = ctx.indicators['bb_lower'][i];
            const avgVol = ctx.volumes.slice(Math.max(0,i-20), i).reduce((a,b) => a+b, 0) / Math.min(20, i);
            const volRatio = avgVol > 0 ? ctx.volumes[i] / avgVol : 0;
            const regime = ctx.indicators['regime'][i];
            const session = getSessionFromTime(ctx.times[i]);
            log.info(`[DeepSim DEBUG] 02:27 candle: close=${close.toFixed(1)}, bb_lower=${bbLower.toFixed(1)}, below=${close < bbLower}, volRatio=${volRatio.toFixed(2)}, spike=${volRatio > 2.5}, regime=${regime}, session=${session}`);
            break;
          }
        }
      }
      
      // 🔧 关键: 价格位置因子列表 - 与实时触发 ConfigurableStrategyService.ts:321 保持一致
      const PRICE_POSITION_FACTORS = ['BB_LOWER', 'BB_UPPER', 'NEAR_HIGH', 'NEAR_LOW'];
      
      signalFn = (i: number): number => {
        // 行情过滤
        if (allowedRegimes.length > 0) {
          const currentRegime = ctx.indicators['regime'][i] as Regime;
          if (!allowedRegimes.includes(currentRegime)) {
            return 0;
          }
        }
        
        // 时段过滤
        if (allowedSessions.length > 0) {
          const candleTime = ctx.times[i];
          const currentSession = getSessionFromTime(candleTime);
          if (!allowedSessions.includes(currentSession)) {
            return 0;
          }
        }
        
        let direction = 0;
        for (const sf of structuredFactors) {
          const def = factorLib[sf.id];
          if (!def) {
            log.warn(`[DeepSim] Unknown factor ID: ${sf.id}`);
            continue;
          }
          
          // 🔧 关键修复: 价格位置因子使用前一根K线，避免实时价格波动误触发
          // 与 ConfigurableStrategyService.ts:428 保持完全一致
          const useIdx = PRICE_POSITION_FACTORS.includes(sf.id) ? Math.max(0, i - 1) : i;
          const res = def.logic(useIdx, ctx, sf.value);
          
          if (res === 0) return 0;
          if (res === 1 || res === -1) direction = res;
        }
        return direction;
      };
    } else if (hasParams) {
      // 使用旧版 params 格式
      const factorLib = strategyEngine.getFactorLibrary(ctx);
      const factorEntries = Object.entries(strategy.params!);
      
      log.info(`[DeepSim] Using params: ${JSON.stringify(strategy.params)}`);
      
      signalFn = (i: number): number => {
        // 行情过滤
        if (allowedRegimes.length > 0) {
          const currentRegime = ctx.indicators['regime'][i] as Regime;
          if (!allowedRegimes.includes(currentRegime)) {
            return 0;
          }
        }
        
        // 时段过滤
        if (allowedSessions.length > 0) {
          const candleTime = ctx.times[i];
          const currentSession = getSessionFromTime(candleTime);
          if (!allowedSessions.includes(currentSession)) {
            return 0;
          }
        }
        
        let direction = 0;
        for (const [factorId, paramValue] of factorEntries) {
          const def = factorLib[factorId];
          if (!def) {
            log.warn(`[DeepSim] Unknown factor ID: ${factorId}`);
            continue;
          }
          const res = def.logic(i, ctx, Math.abs(paramValue));
          if (res === 0) return 0;
          if (res === 1 || res === -1) direction = res;
        }
        return direction;
      };
    } else {
      // 回退到解析字符串
      log.info(`[DeepSim] No params, falling back to parseStrategy`);
      const baseFn = strategyEngine.parseStrategy(strategy.composition, ctx);
      
      // 包装行情和时段过滤
      signalFn = (i: number): number => {
        // 行情过滤
        if (allowedRegimes.length > 0) {
          const currentRegime = ctx.indicators['regime'][i] as Regime;
          if (!allowedRegimes.includes(currentRegime)) {
            return 0;
          }
        }
        
        // 时段过滤
        if (allowedSessions.length > 0) {
          const candleTime = ctx.times[i];
          const currentSession = getSessionFromTime(candleTime);
          if (!allowedSessions.includes(currentSession)) {
            return 0;
          }
        }
        
        return baseFn(i);
      };
    }

    // 6. 使用 StrategyEngine 回测 (确保与智能挖掘一致)
    // 传递 userStartTimeMs 过滤掉预热期的交易
    // 冷却时间 = 10 bar (10分钟，同一策略10分钟内只触发一次)
    const result = strategyEngine.backtest(ctx, signalFn, holdBars, 10, userStartTimeMs);
    
    log.info(`[DeepSim] Found ${result.trades.length} trades after filtering warmup period`);

    // 7. 转换为 DeepSimTrade 格式 (添加技术指标)
    const trades: DeepSimTrade[] = await Promise.all(result.trades.map(async (t, idx) => {
      // 找到开仓时的 K线索引
      const entryIdx = ctx.times.findIndex(time => time === t.entryTime);
      
      // 获取技术指标
      const rsi = entryIdx >= 0 ? ctx.indicators['rsi'][entryIdx] : null;
      const bbUpper = entryIdx >= 0 ? ctx.indicators['bb_upper'][entryIdx] : 0;
      const bbLower = entryIdx >= 0 ? ctx.indicators['bb_lower'][entryIdx] : 0;
      const bbMiddle = entryIdx >= 0 ? ctx.indicators['bb_middle'][entryIdx] : 0;
      const bbWidth = bbMiddle > 0 ? ((bbUpper - bbLower) / bbMiddle) * 100 : 0;
      const macdHist = entryIdx >= 0 ? ctx.indicators['macd_hist'][entryIdx] : null;
      const atr = entryIdx >= 0 ? ctx.indicators['atr'][entryIdx] : 0;
      const atrPercent = t.entryPrice > 0 ? (atr / t.entryPrice) * 100 : 0;
      
      // 动量
      const mom5 = entryIdx >= 5 ? ((ctx.closes[entryIdx] - ctx.closes[entryIdx-5]) / ctx.closes[entryIdx-5]) * 100 : 0;
      const mom10 = entryIdx >= 10 ? ((ctx.closes[entryIdx] - ctx.closes[entryIdx-10]) / ctx.closes[entryIdx-10]) * 100 : 0;

      // 成交量比
      const avgVol = entryIdx >= 20 ? ctx.volumes.slice(entryIdx-20, entryIdx).reduce((a,b) => a+b, 0) / 20 : ctx.volumes[entryIdx] || 1;
      const volRatio = avgVol > 0 ? ctx.volumes[entryIdx] / avgVol : 1;

      // BB 位置
      let bbPosition: 'above_upper' | 'below_lower' | 'middle' = 'middle';
      if (entryIdx >= 0) {
        if (ctx.closes[entryIdx] > bbUpper) bbPosition = 'above_upper';
        else if (ctx.closes[entryIdx] < bbLower) bbPosition = 'below_lower';
      }

      // 价格行为上下文
      const rsiPrev = entryIdx >= 1 ? ctx.indicators['rsi'][entryIdx - 1] : null;
      const rsiChange = (rsi !== null && rsiPrev !== null) ? rsi - rsiPrev : 0;
      const priceVsBBMid = bbMiddle > 0 ? ((t.entryPrice - bbMiddle) / bbMiddle) * 100 : 0;
      const recentHigh3 = entryIdx >= 3 ? Math.max(...ctx.highs.slice(entryIdx - 3, entryIdx)) : t.entryPrice;
      const recentLow3 = entryIdx >= 3 ? Math.min(...ctx.lows.slice(entryIdx - 3, entryIdx)) : t.entryPrice;
      
      // K线形态
      let candlePattern = 'normal';
      if (entryIdx >= 0) {
        const body = Math.abs(ctx.closes[entryIdx] - ctx.opens[entryIdx]);
        const range = ctx.highs[entryIdx] - ctx.lows[entryIdx];
        if (range > 0 && body / range < 0.1) candlePattern = 'doji';
        else if (range > 0 && body / range > 0.7) candlePattern = 'strong';
      }

      // 短期支撑阻力位计算 (使用最近1小时的高低点)
      // 10分钟策略用 60根 1m K线 = 1小时
      const hourStart = Math.max(0, entryIdx - 60);
      const hourHigh = entryIdx > hourStart ? Math.max(...ctx.highs.slice(hourStart, entryIdx)) : t.entryPrice;
      const hourLow = entryIdx > hourStart ? Math.min(...ctx.lows.slice(hourStart, entryIdx)) : t.entryPrice;
      
      // 计算价格距离1小时高低点的%
      const distToHigh = hourHigh > 0 ? ((hourHigh - t.entryPrice) / t.entryPrice) * 100 : 0;  // 正=在高点下方
      const distToLow = hourLow > 0 ? ((t.entryPrice - hourLow) / t.entryPrice) * 100 : 0;    // 正=在低点上方

      // 更多技术指标
      const willr = entryIdx >= 0 ? ctx.indicators['willr']?.[entryIdx] : null;
      const stochK = entryIdx >= 0 ? ctx.indicators['stoch_k']?.[entryIdx] : null;
      const stochD = entryIdx >= 0 ? ctx.indicators['stoch_d']?.[entryIdx] : null;
      const adx = entryIdx >= 0 ? ctx.indicators['adx']?.[entryIdx] : null;
      const cci = entryIdx >= 0 ? ctx.indicators['cci']?.[entryIdx] : null;
      const ema9 = entryIdx >= 0 ? ctx.indicators['ema9']?.[entryIdx] : null;
      const ema20 = entryIdx >= 0 ? ctx.indicators['ema20']?.[entryIdx] : null;
      const priceVsEma20 = ema20 ? ((t.entryPrice - ema20) / ema20) * 100 : 0;

      // K线形态详细
      let upperWick = 0, lowerWick = 0, bodyRatio = 0;
      if (entryIdx >= 0) {
        const o = ctx.opens[entryIdx], h = ctx.highs[entryIdx], l = ctx.lows[entryIdx], c = ctx.closes[entryIdx];
        const range = h - l;
        if (range > 0) {
          upperWick = (h - Math.max(o, c)) / range * 100;
          lowerWick = (Math.min(o, c) - l) / range * 100;
          bodyRatio = Math.abs(c - o) / range * 100;
        }
      }

      // 直接使用 context 中的 regime (已经通过 replaceRegimeWithHmm 替换过)
      // 不再使用 getRegimeForTime 回退逻辑，确保与智能挖掘一致
      const regime = entryIdx >= 0 ? ctx.indicators['regime'][entryIdx] : 'SIDEWAYS';

      return {
        id: `${t.entryTime}-${t.direction}-${idx}`,
        entryTime: t.entryTime,
        entryPrice: t.entryPrice,
        exitTime: t.exitTime,
        exitPrice: t.exitPrice,
        direction: t.direction,
        result: t.result,
        pnl: t.pnl,
        indicators: {
          rsi,
          bbPosition,
          bbWidth,
          bbUpper,
          bbLower,
          macdHist,
          mom5,
          mom10,
          cvd: 0, // CVD 需要 tick 数据，回测中不可用
          atrPercent,
          volRatio,
          regime: regime, // 使用 HMM 行情
          session: entryIdx >= 0 ? ctx.indicators['session'][entryIdx] : 'asia',
          // 价格行为上下文
          rsiPrev,
          rsiChange,
          priceVsBBMid,
          recentHigh3,
          recentLow3,
          candlePattern,
          // 1小时高低点 (支撑/阻力)
          dayHigh: hourHigh,
          dayLow: hourLow,
          distToHigh,  // 距1h高%
          distToLow,   // 距1h低%
          // 更多技术指标
          willr,
          stochK,
          stochD,
          adx,
          cci,
          ema9,
          ema20,
          priceVsEma20,
          // K线形态详细
          upperWick,
          lowerWick,
          bodyRatio,
        },
      };
    }));

    const wins = trades.filter(t => t.result === 'WIN').length;
    const losses = trades.length - wins;
    const pnl = trades.reduce((sum, t) => sum + t.pnl, 0);
    const winRate = trades.length > 0 ? (wins / trades.length) * 100 : 0;

    log.info(`[DeepSim] Found ${trades.length} trades, WR=${winRate.toFixed(1)}%, PnL=${pnl.toFixed(1)}`);

    return {
      strategy: strategy.composition,
      trades,
      metrics: {
        total: trades.length,
        wins,
        losses,
        winRate,
        pnl,
      },
    };
  }

  /**
   * 获取 AI 决策
   * 使用历史失败特征让 AI 做更精准的判断
   */
  async getAIDecision(req: AIDecisionRequest): Promise<AIDecision> {
    const { trade, strategyId, strategyWinRate, totalTrades, lossPattern, duration = '10m' } = req;

    // 构建 MarketContext - 包含所有指标
    const marketContext: MarketContext = {
      regime: trade.indicators.regime,
      rsi: trade.indicators.rsi,
      cvd: trade.indicators.cvd,
      bollingerPosition: trade.indicators.bbPosition,
      price: trade.entryPrice,
      bbUpper: trade.indicators.bbUpper,
      bbLower: trade.indicators.bbLower,
      bbWidth: trade.indicators.bbWidth,
      macdHist: trade.indicators.macdHist ?? undefined,
      mom5: trade.indicators.mom5,
      mom10: trade.indicators.mom10,
      atrPercent: trade.indicators.atrPercent,
      volRatio: trade.indicators.volRatio,
      // 价格行为上下文
      rsiPrev: trade.indicators.rsiPrev,
      rsiChange: trade.indicators.rsiChange,
      priceVsBBMid: trade.indicators.priceVsBBMid,
      recentHigh3: trade.indicators.recentHigh3,
      recentLow3: trade.indicators.recentLow3,
      candlePattern: trade.indicators.candlePattern,
      // 新增指标 - 用于 AI 决策
      willr: trade.indicators.willr ?? undefined,
      stochK: trade.indicators.stochK ?? undefined,
      stochD: trade.indicators.stochD ?? undefined,
      adx: trade.indicators.adx ?? undefined,
      cci: trade.indicators.cci ?? undefined,
      distToHigh: trade.indicators.distToHigh ?? undefined,
      distToLow: trade.indicators.distToLow ?? undefined,
      upperWick: trade.indicators.upperWick ?? undefined,
      lowerWick: trade.indicators.lowerWick ?? undefined,
      bodyRatio: trade.indicators.bodyRatio ?? undefined,
    };

    // 构建 Signal
    const signal = {
      symbol: 'BTCUSDT',
      type: trade.direction === 'CALL' ? 'STRONG_CALL' as const : 'STRONG_PUT' as const,
      price: trade.entryPrice,
      time: trade.entryTime,
      reasons: [strategyId],
      confidence: 70,
      strategyId,
    };

    // 调用 TradeDecisionService 的直接决策方法 (传入失败特征)
    const result = await this.tradeDecisionService.makeDecisionWithLossPattern(
      signal, 
      duration, 
      marketContext,
      strategyWinRate ?? 60,
      totalTrades ?? 0,
      lossPattern
    );
    return result.decision;
  }

  /**
   * 获取 AI 复盘
   * 直接基于传入的 trade 数据生成复盘，不依赖 LanceDB
   */
  async getAIReview(req: AIReviewRequest): Promise<AIReview | null> {
    const { trade, strategyId, strategyWinRate, duration = '10m' } = req;

    // 直接调用 reviewTradeDirectly 方法 (传入策略信息和时段)
    const review = await this.tradeDecisionService.reviewTradeDirectly(
      trade.direction,
      trade.entryPrice,
      trade.exitPrice,
      trade.result,
      duration,
      {
        regime: trade.indicators.regime,
        rsi: trade.indicators.rsi,
        cvd: trade.indicators.cvd,
        bollingerPosition: trade.indicators.bbPosition,
        price: trade.entryPrice,
        bbWidth: trade.indicators.bbWidth,
        mom5: trade.indicators.mom5,
        mom10: trade.indicators.mom10,
        atrPercent: trade.indicators.atrPercent,
        volRatio: trade.indicators.volRatio,
      },
      strategyId,
      strategyWinRate,
      trade.indicators.session  // 传入时段
    );

    return review;
  }

  /**
   * 保存到 LanceDB
   * 使用 saveSettledTrade 直接保存已结算的交易，标记 source 为 'backtest'
   */
  async saveToLance(req: SaveToLanceRequest): Promise<{ saved: number; errors: string[] }> {
    const { trades, strategyId, duration } = req;
    const errors: string[] = [];
    let saved = 0;

    for (const trade of trades) {
      try {
        // 从 trade.aiDecision 获取 AI 决策信息 (如果有)
        const aiApproved = trade.aiDecision?.approved ?? true;
        const aiConfidence = trade.aiDecision?.confidence ?? 70;
        const aiReason = trade.aiDecision?.reason || `回测策略: ${strategyId}`;
        
        // 直接使用 saveSettledTrade 保存已结算的交易
        const success = await this.tradeDecisionService.saveSettledTrade({
          id: `backtest-${trade.id}`,
          timestamp: trade.entryTime,
          symbol: 'BTCUSDT',
          duration: duration as any,
          direction: trade.direction,
          signalType: trade.direction === 'CALL' ? 'STRONG_CALL' : 'STRONG_PUT',
          entryPrice: trade.entryPrice,
          exitPrice: trade.exitPrice,
          result: trade.result as 'WIN' | 'LOSS',
          regime: trade.indicators.regime,
          rsi: trade.indicators.rsi,
          cvd: trade.indicators.cvd,
          bollingerPosition: trade.indicators.bbPosition,
          aiApproved,
          aiConfidence,
          aiReason,
          strategyId: strategyId,
          session: trade.indicators.session || 'unknown',
          source: 'backtest',
        });

        if (success) {
          saved++;
        } else {
          errors.push(`Trade ${trade.id}: Failed to save`);
        }
      } catch (error: any) {
        errors.push(`Trade ${trade.id}: ${error?.message || 'Unknown error'}`);
      }
    }

    log.info(`[DeepSim] Saved ${saved}/${trades.length} trades to LanceDB (source: backtest)`);
    return { saved, errors };
  }

  /**
   * 分析交易数据 - 让 AI 学习历史模式并总结规律
   */
  async analyzeLossPattern(trades: DeepSimTrade[], strategyId?: string): Promise<LossPattern> {
    const lossTrades = trades.filter(t => t.result === 'LOSS');
    const winTrades = trades.filter(t => t.result === 'WIN');
    
    // 构建简洁的交易列表
    const maxTrades = Math.min(trades.length, 200);
    const sampleTrades = trades.slice(0, maxTrades);
    
    const tradesData = sampleTrades.map(t => ({
      result: t.result as 'WIN' | 'LOSS',
      dir: t.direction === 'CALL' ? 'C' : 'P',  // 方向
      price: Math.round(t.entryPrice),           // 开仓价
      // 基础指标
      rsi: Math.round(t.indicators.rsi ?? 50),
      rsiChg: +(t.indicators.rsiChange ?? 0).toFixed(1),
      pos: +(t.indicators.priceVsBBMid ?? 0).toFixed(2),
      mom5: +t.indicators.mom5.toFixed(2),
      mom10: +t.indicators.mom10.toFixed(2),
      bbWidth: +t.indicators.bbWidth.toFixed(2),
      atr: +t.indicators.atrPercent.toFixed(2),
      volRatio: +t.indicators.volRatio.toFixed(2),
      macd: Math.round(t.indicators.macdHist ?? 0),
      // 1小时支撑阻力位
      distHigh: +(t.indicators.distToHigh ?? 0).toFixed(2),
      distLow: +(t.indicators.distToLow ?? 0).toFixed(2),
      // 更多指标
      willr: Math.round(t.indicators.willr ?? -50),
      stochK: Math.round(t.indicators.stochK ?? 50),
      adx: Math.round(t.indicators.adx ?? 20),
      cci: Math.round(t.indicators.cci ?? 0),
      vsEma: +(t.indicators.priceVsEma20 ?? 0).toFixed(2),
      // K线形态
      upWick: Math.round(t.indicators.upperWick ?? 0),
      dnWick: Math.round(t.indicators.lowerWick ?? 0),
      body: Math.round(t.indicators.bodyRatio ?? 50),
      pattern: t.indicators.candlePattern?.charAt(0) || 'n',  // d=doji, s=strong, n=normal
      // 行情/时段
      regime: t.indicators.regime.charAt(0),
      session: t.indicators.session.charAt(0),
    }));

    // 简单统计
    const calcStats = (list: DeepSimTrade[]) => ({
      avgRsi: list.length > 0 ? list.reduce((s, t) => s + (t.indicators.rsi ?? 50), 0) / list.length : 50,
      avgRsiChange: list.length > 0 ? list.reduce((s, t) => s + (t.indicators.rsiChange ?? 0), 0) / list.length : 0,
      avgPriceVsBBMid: list.length > 0 ? list.reduce((s, t) => s + (t.indicators.priceVsBBMid ?? 0), 0) / list.length : 0,
      avgMom5: list.length > 0 ? list.reduce((s, t) => s + t.indicators.mom5, 0) / list.length : 0,
      bearishRatio: list.length > 0 ? list.filter(t => t.indicators.regime === 'BEARISH').length / list.length : 0,
      sidewaysRatio: list.length > 0 ? list.filter(t => t.indicators.regime === 'SIDEWAYS').length / list.length : 0,
    });

    // 判断策略方向 (根据第一笔交易)
    const direction = trades.length > 0 ? trades[0].direction : 'CALL';
    
    // 调用 AI 分析历史数据
    const aiAnalysis = await this.tradeDecisionService.analyzeTradePatterns(
      tradesData,
      strategyId || 'unknown',
      winTrades.length,
      lossTrades.length,
      direction  // 传入策略方向
    );

    return {
      totalTrades: trades.length,
      winCount: winTrades.length,
      lossCount: lossTrades.length,
      loss: calcStats(lossTrades),
      win: calcStats(winTrades),
      keyDifferences: [],
      description: aiAnalysis?.summary || `共${trades.length}笔交易，胜${winTrades.length}负${lossTrades.length}`,
      tradesData,
      aiAnalysis,
    };
  }

  // 注意: buildContext, parseStrategy, backtest 等方法已移至 StrategyEngine
  // DeepSimService 现在通过 strategyEngine 单例调用这些方法
}

// 导出单例
export const deepSimService = DeepSimService.getInstance();
