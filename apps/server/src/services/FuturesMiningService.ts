/**
 * FuturesMiningService - 合约因子挖掘服务
 * 
 * 复用 StrategyEngine 的因子库，使用合约交易规则:
 * - TP/SL 出场 (而非固定时间)
 * - 支持杠杆计算
 * - 计算胜率、盈亏比、最大回撤、Sharpe
 */

import { log } from '../utils/logger.js';
import { tardisDataService } from './TardisDataService.js';
import { strategyEngine, type Candle, type StrategyContext, type FactorDef } from './StrategyEngine.js';
import { ATR } from 'technicalindicators';
import Database from 'better-sqlite3';
import * as path from 'path';

// ============================================================
// 类型定义
// ============================================================

export interface FuturesMiningRequest {
  symbol: string;
  timeframe: '1m' | '5m' | '15m';  // K线周期
  days: number;
  startDate?: string;  // YYYY-MM-DD
  endDate?: string;    // YYYY-MM-DD
  
  // 因子配置
  factors: {
    id: string;
    params: { start: number; end: number; step: number };
  }[];
  
  // 过滤条件
  filters?: {
    sessions?: string[];       // asia, europe, us
    regimes?: string[];        // HMM 行情类型
    minSignals?: number;       // 最少信号数
  };
  
  // 合约参数
  leverage: number;            // 杠杆倍数 (默认 10)
  tpAtrMultiple: number;       // 止盈 ATR 倍数 (默认 2)
  slAtrMultiple: number;       // 止损 ATR 倍数 (默认 1)
  
  // 目标
  target: {
    minWinRate: number;        // 最低胜率 (如 55)
    minProfitFactor: number;   // 最低盈亏比 (如 1.2)
  };
}

export interface FuturesMiningTrade {
  entryTime: number;
  entryPrice: number;
  side: 'LONG' | 'SHORT';
  exitTime: number;
  exitPrice: number;
  exitReason: 'tp' | 'sl' | 'timeout';
  pnl: number;           // USDT 盈亏
  pnlPercent: number;    // 百分比盈亏 (含杠杆)
  duration: number;      // 持仓时长 (分钟)
}

export interface FuturesMiningResult {
  composition: string;       // 策略组合字符串
  params: Record<string, number>;
  paramsDesc: string;        // 参数描述
  
  // 统计指标
  metrics: {
    signals: number;         // 信号数
    wins: number;
    losses: number;
    winRate: number;         // 胜率 %
    profitFactor: number;    // 盈亏比
    totalPnl: number;        // 总盈亏 USDT
    avgPnl: number;          // 平均盈亏
    maxDrawdown: number;     // 最大回撤 %
    sharpeRatio: number;     // Sharpe 比率
    avgDuration: number;     // 平均持仓时长 (分钟)
    equityCurve: number[];   // 资金曲线 (归一化)
  };
  
  trades: FuturesMiningTrade[];
}

// ============================================================
// FuturesMiningService
// ============================================================

class FuturesMiningService {
  private static instance: FuturesMiningService;
  private regimeDb: Database.Database | null = null;

  private constructor() {
    this.initRegimeDb();
  }

  static getInstance(): FuturesMiningService {
    if (!FuturesMiningService.instance) {
      FuturesMiningService.instance = new FuturesMiningService();
    }
    return FuturesMiningService.instance;
  }

  /**
   * 初始化 HMM 行情数据库连接
   */
  private initRegimeDb(): void {
    try {
      const dbPath = path.join('/app/regime-data', 'regime_cache.db');
      this.regimeDb = new Database(dbPath, { readonly: true });
      log.info(`[FuturesMining] Connected to regime cache database`);
    } catch (error: any) {
      log.warn(`[FuturesMining] Failed to connect regime cache DB: ${error.message}`);
    }
  }

  /**
   * 生成参数范围
   */
  private generateRange(config: { start: number; end: number; step: number }): number[] {
    const res: number[] = [];
    for (let v = config.start; v <= config.end; v += config.step) {
      res.push(Number(v.toFixed(2)));
    }
    return res;
  }

  /**
   * 加载 HMM 行情数据
   */
  private loadHmmRegimes(startTime: number, endTime: number): Map<number, string> {
    const hmmRegimes = new Map<number, string>();
    
    if (!this.regimeDb) return hmmRegimes;

    try {
      const stmt = this.regimeDb.prepare(`
        SELECT timestamp, regime FROM regime_cache 
        WHERE symbol = ? AND timestamp BETWEEN ? AND ?
        ORDER BY timestamp
      `);
      const results = stmt.all('BTC-USDT-SWAP', startTime, endTime) as Array<{ timestamp: number; regime: string }>;
      
      for (const record of results) {
        hmmRegimes.set(record.timestamp * 1000, record.regime);
      }
      
      log.info(`[FuturesMining] Loaded ${results.length} HMM regime records`);
    } catch (error: any) {
      log.warn(`[FuturesMining] Failed to load HMM regimes: ${error.message}`);
    }
    
    return hmmRegimes;
  }

  /**
   * 获取可用因子列表 (合约专用)
   * 
   * 参数范围设计原则:
   * 1. 百分比类 (动量): 步长 0.1%，覆盖实际分布的 5%-95% 区间
   * 2. 周期类 (突破): 步长 3-5，避免过拟合
   * 3. 倍数类 (成交量/ATR): 步长 0.25，精细但不过度
   * 4. 震荡器类 (RSI/CCI): 步长 2-3，覆盖经典阈值附近
   * 5. 形态类 (插针): 步长 0.25，影子比例敏感
   */
  getAvailableFactors(): { id: string; name: string; category: string; defaultVal: number; range: { start: number; end: number; step: number } }[] {
    return [
      // 短线动量 - BTC 1m 实测: 10%ile=-0.11%, 90%ile=0.11%, 使用 0.1% 步长
      { id: 'PRICE_PUMP_1M', name: '1分钟急涨', category: '短线动量', defaultVal: 0.8, range: { start: 0.4, end: 1.2, step: 0.1 } },
      { id: 'PRICE_DUMP_1M', name: '1分钟急跌', category: '短线动量', defaultVal: 0.8, range: { start: 0.4, end: 1.2, step: 0.1 } },
      { id: 'PRICE_PUMP_3M', name: '3分钟急涨', category: '短线动量', defaultVal: 1.5, range: { start: 0.8, end: 2.4, step: 0.2 } },
      { id: 'PRICE_DUMP_3M', name: '3分钟急跌', category: '短线动量', defaultVal: 1.5, range: { start: 0.8, end: 2.4, step: 0.2 } },
      
      // 突破 - 周期数敏感，使用步长 3 避免过拟合
      { id: 'BREAKOUT_HIGH', name: '突破前N根高点', category: '突破', defaultVal: 20, range: { start: 12, end: 36, step: 3 } },
      { id: 'BREAKOUT_LOW', name: '突破前N根低点', category: '突破', defaultVal: 20, range: { start: 12, end: 36, step: 3 } },
      { id: 'FAKE_BREAKOUT_HIGH', name: '假突破高点', category: '突破', defaultVal: 20, range: { start: 12, end: 36, step: 3 } },
      { id: 'FAKE_BREAKOUT_LOW', name: '假突破低点', category: '突破', defaultVal: 20, range: { start: 12, end: 36, step: 3 } },
      
      // K线形态 - 连续根数固定，插针比例精细化
      { id: 'CONSECUTIVE_UP', name: '连续N根阳线', category: 'K线形态', defaultVal: 3, range: { start: 2, end: 5, step: 1 } },
      { id: 'CONSECUTIVE_DOWN', name: '连续N根阴线', category: 'K线形态', defaultVal: 3, range: { start: 2, end: 5, step: 1 } },
      { id: 'PIN_LONG', name: '下插针', category: 'K线形态', defaultVal: 2.0, range: { start: 1.5, end: 3.0, step: 0.25 } },
      { id: 'PIN_SHORT', name: '上插针', category: 'K线形态', defaultVal: 2.0, range: { start: 1.5, end: 3.0, step: 0.25 } },
      
      // 成交量 - 倍数步长 0.25，行业标准 1.5x-3x
      { id: 'VOL_CLIMAX_SELL', name: '放量急跌反弹', category: '成交量', defaultVal: 2.0, range: { start: 1.5, end: 3.0, step: 0.25 } },
      { id: 'VOL_CLIMAX_BUY', name: '放量急涨回调', category: '成交量', defaultVal: 2.0, range: { start: 1.5, end: 3.0, step: 0.25 } },
      { id: 'VOL_SPIKE', name: '放量', category: '成交量', defaultVal: 1.8, range: { start: 1.25, end: 2.75, step: 0.25 } },
      
      // RSI - 步长 2，覆盖经典阈值 (30/70) 及变体
      { id: 'RSI_OVERBOUGHT', name: 'RSI超买', category: 'RSI', defaultVal: 70, range: { start: 64, end: 78, step: 2 } },
      { id: 'RSI_OVERSOLD', name: 'RSI超卖', category: 'RSI', defaultVal: 30, range: { start: 22, end: 36, step: 2 } },
      { id: 'RSI_BULL_DIV', name: 'RSI底背离', category: 'RSI', defaultVal: 10, range: { start: 6, end: 18, step: 2 } },
      { id: 'RSI_BEAR_DIV', name: 'RSI顶背离', category: 'RSI', defaultVal: 12, range: { start: 6, end: 18, step: 2 } },
      
      // 布林带 - 无参数，仅开关
      { id: 'BB_UPPER', name: 'BB上轨突破', category: '布林带', defaultVal: 0, range: { start: 0, end: 0, step: 1 } },
      { id: 'BB_LOWER', name: 'BB下轨突破', category: '布林带', defaultVal: 0, range: { start: 0, end: 0, step: 1 } },
      
      // 过滤因子 - ATR 倍数步长 0.1
      { id: 'ATR_HIGH', name: '高波动', category: '过滤', defaultVal: 1.5, range: { start: 1.2, end: 2.0, step: 0.1 } },
      { id: 'ATR_LOW', name: '低波动', category: '过滤', defaultVal: 0.7, range: { start: 0.5, end: 0.9, step: 0.1 } },
      { id: 'EMA_ABOVE', name: '价格在EMA上', category: '过滤', defaultVal: 0, range: { start: 0, end: 0, step: 1 } },
      { id: 'EMA_BELOW', name: '价格在EMA下', category: '过滤', defaultVal: 0, range: { start: 0, end: 0, step: 1 } },
      
      // HMM 行情过滤 - 无参数，仅开关
      { id: 'REGIME_TREND', name: '趋势行情', category: 'HMM行情', defaultVal: 0, range: { start: 0, end: 0, step: 1 } },
      { id: 'REGIME_SIDEWAYS', name: '震荡行情', category: 'HMM行情', defaultVal: 0, range: { start: 0, end: 0, step: 1 } },
      { id: 'REGIME_VOLATILE', name: '高波动行情', category: 'HMM行情', defaultVal: 0, range: { start: 0, end: 0, step: 1 } },
      { id: 'REGIME_STRONG_TREND', name: '强势趋势', category: 'HMM行情', defaultVal: 0, range: { start: 0, end: 0, step: 1 } },
      { id: 'REGIME_CHOPPY', name: '高波震荡', category: 'HMM行情', defaultVal: 0, range: { start: 0, end: 0, step: 1 } },
    ];
  }

  /**
   * 聚合 1m K线到更高时间框架
   */
  private aggregateCandles(candles1m: Candle[], timeframe: '1m' | '5m' | '15m'): Candle[] {
    if (timeframe === '1m') return candles1m;
    
    const intervalMinutes = timeframe === '5m' ? 5 : 15;
    const intervalMs = intervalMinutes * 60 * 1000;
    const result: Candle[] = [];
    
    let bucket: Candle[] = [];
    let bucketStart = 0;
    
    for (const candle of candles1m) {
      const candleTime = candle.time;
      const candleBucket = Math.floor(candleTime / intervalMs) * intervalMs;
      
      if (bucketStart === 0) {
        bucketStart = candleBucket;
      }
      
      if (candleBucket !== bucketStart && bucket.length > 0) {
        // 聚合当前 bucket
        result.push({
          time: bucketStart,
          open: bucket[0].open,
          high: Math.max(...bucket.map(c => c.high)),
          low: Math.min(...bucket.map(c => c.low)),
          close: bucket[bucket.length - 1].close,
          volume: bucket.reduce((sum, c) => sum + c.volume, 0),
        });
        bucket = [];
        bucketStart = candleBucket;
      }
      
      bucket.push(candle);
    }
    
    // 处理最后一个 bucket
    if (bucket.length > 0) {
      result.push({
        time: bucketStart,
        open: bucket[0].open,
        high: Math.max(...bucket.map(c => c.high)),
        low: Math.min(...bucket.map(c => c.low)),
        close: bucket[bucket.length - 1].close,
        volume: bucket.reduce((sum, c) => sum + c.volume, 0),
      });
    }
    
    return result;
  }

  /**
   * 执行因子挖掘
   */
  async mine(req: FuturesMiningRequest): Promise<FuturesMiningResult[]> {
    const {
      symbol,
      timeframe = '1m',
      days,
      startDate,
      endDate,
      factors,
      filters = {},
      leverage = 10,
      tpAtrMultiple = 2,
      slAtrMultiple = 1,
      target,
    } = req;

    log.info(`[FuturesMining] Starting mining: ${symbol} ${timeframe} | Factors: ${factors.map(f => f.id).join(', ')}`);

    // 1. 加载数据
    let startTime: number;
    let endTime: number;
    
    if (startDate && endDate) {
      startTime = Math.floor(new Date(startDate + 'T00:00:00Z').getTime() / 1000);
      endTime = Math.floor(new Date(endDate + 'T23:59:59Z').getTime() / 1000);
    } else {
      endTime = Math.floor(Date.now() / 1000);
      startTime = endTime - (days * 24 * 3600);
    }

    // 预热数据量: 1440 根 1m K线 (24小时) + 50 根指标计算预热
    // 这是 NEAR_HIGH/NEAR_LOW 因子正确计算所需的
    const WARMUP_BARS = 1440 + 50;
    const warmupStartTime = startTime - (WARMUP_BARS * 60);  // 每根 K线 60 秒
    const userStartTimeMs = startTime * 1000;  // 用户实际请求的开始时间 (毫秒)
    
    log.info(`[FuturesMining] Loading warmup data from ${new Date(warmupStartTime * 1000).toISOString()}`);

    // 使用正确的 symbol 加载 1m 数据 (包含预热期)
    // Symbol 格式转换：BTC-USDT-SWAP -> BTCUSDT
    const dbSymbol = symbol.replace(/-SWAP$/, '').replace(/-/g, '');
    
    const rawCandles1m = tardisDataService.getKlinesByTimeRange(dbSymbol, warmupStartTime, endTime);
    if (rawCandles1m.length === 0) {
      throw new Error(`No data for ${dbSymbol} (symbol: ${symbol})`);
    }

    // 转换时间戳为毫秒
    const candles1m: Candle[] = rawCandles1m.map(c => ({ ...c, time: c.time * 1000 }));
    
    // 聚合到目标时间框架
    const candles = this.aggregateCandles(candles1m, timeframe);
    log.info(`[FuturesMining] Loaded ${candles.length} candles`);

    // 2. 构建策略上下文
    const context = strategyEngine.buildContext(candles);

    // 2.5. 加载 HMM 行情数据
    const hmmRegimes = this.loadHmmRegimes(startTime, endTime);
    if (hmmRegimes.size > 0) {
      for (let i = 0; i < context.times.length; i++) {
        const time = context.times[i];
        for (const [t, regime] of hmmRegimes.entries()) {
          if (Math.abs(t - time) < 60000) {
            context.indicators['regime'][i] = regime;
            break;
          }
        }
      }
      log.info(`[FuturesMining] Replaced regimes with HMM data`);
    }

    // 3. 计算 ATR
    const atrPeriod = 14;
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const closes = candles.map(c => c.close);
    const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: atrPeriod });
    const atr: (number | null)[] = new Array(candles.length - atrValues.length).fill(null).concat(atrValues);

    // 4. 获取因子库
    const FACTOR_LIB = strategyEngine.getFactorLibrary(context);

    // 5. 生成参数网格
    const results: FuturesMiningResult[] = [];
    const paramGrids = factors.map(f => ({
      id: f.id,
      values: this.generateRange(f.params),
    }));

    // 笛卡尔积生成所有组合
    const combinations = this.cartesianProduct(paramGrids);
    log.info(`[FuturesMining] Total combinations: ${combinations.length}`);

    // 6. 遍历每个组合
    for (const combo of combinations) {
      const params: Record<string, number> = {};
      const factorIds: string[] = [];
      
      for (const { id, value } of combo) {
        params[id] = value;
        factorIds.push(id);
      }

      // 7. 回测该组合
      const result = this.backtestCombo(
        candles,
        context,
        FACTOR_LIB,
        factorIds,
        params,
        atr,
        leverage,
        tpAtrMultiple,
        slAtrMultiple,
        filters,
        userStartTimeMs  // 传递用户请求的开始时间，过滤掉预热期交易
      );

      // 8. 过滤不符合目标的结果
      const minSig = filters.minSignals ?? 10;
      if (
        result.metrics.signals >= minSig &&
        result.metrics.winRate >= target.minWinRate &&
        result.metrics.profitFactor >= target.minProfitFactor
      ) {
        results.push(result);
      }
    }

    // 9. 按盈亏比排序
    results.sort((a, b) => b.metrics.profitFactor - a.metrics.profitFactor);

    log.info(`[FuturesMining] Found ${results.length} strategies meeting criteria`);
    return results; // 返回全部结果
  }

  /**
   * 笛卡尔积
   */
  private cartesianProduct(grids: { id: string; values: number[] }[]): { id: string; value: number }[][] {
    if (grids.length === 0) return [[]];
    
    const [first, ...rest] = grids;
    const restProduct = this.cartesianProduct(rest);
    
    const result: { id: string; value: number }[][] = [];
    for (const val of first.values) {
      for (const restCombo of restProduct) {
        result.push([{ id: first.id, value: val }, ...restCombo]);
      }
    }
    return result;
  }

  /**
   * 回测单个因子组合
   * 
   * @param userStartTimeMs 用户请求的开始时间(毫秒)，用于过滤掉预热期交易
   */
  private backtestCombo(
    candles: Candle[],
    context: StrategyContext,
    factorLib: Record<string, FactorDef>,
    factorIds: string[],
    params: Record<string, number>,
    atr: (number | null)[],
    leverage: number,
    tpAtrMultiple: number,
    slAtrMultiple: number,
    filters: FuturesMiningRequest['filters'],
    userStartTimeMs: number  // 用户请求的开始时间
  ): FuturesMiningResult {
    const trades: FuturesMiningTrade[] = [];
    const positionSize = 1000; // 每笔 1000 USDT
    const takerFee = 0.0005;   // 0.05%

    let inPosition = false;
    let position: {
      entryTime: number;
      entryPrice: number;
      side: 'LONG' | 'SHORT';
      tp: number;
      sl: number;
    } | null = null;

    const minIdx = 50;
    const maxIdx = candles.length - 10;

    for (let i = minIdx; i < maxIdx; i++) {
      const candle = candles[i];
      const currentAtr = atr[i];
      
      if (!currentAtr) continue;

      // 检查出场
      if (inPosition && position) {
        let exitPrice: number | null = null;
        let exitReason: 'tp' | 'sl' | 'timeout' | null = null;

        // TP/SL 检查
        if (position.side === 'LONG') {
          if (candle.high >= position.tp) {
            exitPrice = position.tp;
            exitReason = 'tp';
          } else if (candle.low <= position.sl) {
            exitPrice = position.sl;
            exitReason = 'sl';
          }
        } else {
          if (candle.low <= position.tp) {
            exitPrice = position.tp;
            exitReason = 'tp';
          } else if (candle.high >= position.sl) {
            exitPrice = position.sl;
            exitReason = 'sl';
          }
        }

        // 超时出场 (最多持仓 120 根 K 线)
        const holdingBars = i - candles.findIndex(c => c.time === position!.entryTime);
        if (!exitPrice && holdingBars > 120) {
          exitPrice = candle.close;
          exitReason = 'timeout';
        }

        if (exitPrice && exitReason) {
          const priceDiff = position.side === 'LONG'
            ? exitPrice - position.entryPrice
            : position.entryPrice - exitPrice;
          const pnlPercent = (priceDiff / position.entryPrice) * 100 * leverage;
          const grossPnl = positionSize * (pnlPercent / 100);
          const fees = positionSize * (takerFee * 2);
          const pnl = grossPnl - fees;

          trades.push({
            entryTime: position.entryTime,
            entryPrice: position.entryPrice,
            side: position.side,
            exitTime: candle.time,
            exitPrice,
            exitReason,
            pnl,
            pnlPercent,
            duration: Math.round((candle.time - position.entryTime) / 60000),
          });

          inPosition = false;
          position = null;
        }
      }

      // 检查入场
      if (!inPosition) {
        let signal = 0; // 1=做多, -1=做空
        let filterPass = true;

        // 评估所有因子
        for (const factorId of factorIds) {
          const factor = factorLib[factorId];
          if (!factor) continue;

          const val = params[factorId] ?? 0;
          const result = factor.logic(i, context, val);

          if (result === 1) signal = 1;      // 做多
          else if (result === -1) signal = -1; // 做空
          else if (result === 2) filterPass = filterPass && true; // 过滤通过
          else if (result === 0 && factorId.includes('REGIME')) {
            // HMM 行情过滤：如果选择了行情因子但不满足，则不通过
            filterPass = false;
          }
        }

        // Session 过滤
        if (filters?.sessions && filters.sessions.length > 0) {
          const session = context.indicators['session'][i];
          if (!filters.sessions.includes(session)) {
            filterPass = false;
          }
        }

        // HMM 行情过滤
        if (filters?.regimes && filters.regimes.length > 0) {
          const regime = context.indicators['regime'][i];
          if (!filters.regimes.includes(regime)) {
            filterPass = false;
          }
        }

        // 只在用户请求的日期范围内开仓 (过滤掉预热期)
        if (signal !== 0 && filterPass && candle.time >= userStartTimeMs) {
          const side: 'LONG' | 'SHORT' = signal === 1 ? 'LONG' : 'SHORT';
          const entryPrice = candle.close;
          
          let tp: number, sl: number;
          if (side === 'LONG') {
            tp = entryPrice + currentAtr * tpAtrMultiple;
            sl = entryPrice - currentAtr * slAtrMultiple;
          } else {
            tp = entryPrice - currentAtr * tpAtrMultiple;
            sl = entryPrice + currentAtr * slAtrMultiple;
          }

          position = { entryTime: candle.time, entryPrice, side, tp, sl };
          inPosition = true;
        }
      }
    }

    // 计算统计指标
    return this.calculateMetrics(trades, params, factorIds);
  }

  /**
   * 计算统计指标
   */
  private calculateMetrics(
    trades: FuturesMiningTrade[],
    params: Record<string, number>,
    factorIds: string[]
  ): FuturesMiningResult {
    const wins = trades.filter(t => t.pnl > 0).length;
    const losses = trades.filter(t => t.pnl <= 0).length;
    const winRate = trades.length > 0 ? (wins / trades.length) * 100 : 0;

    const totalWinPnl = trades.filter(t => t.pnl > 0).reduce((sum, t) => sum + t.pnl, 0);
    const totalLossPnl = Math.abs(trades.filter(t => t.pnl <= 0).reduce((sum, t) => sum + t.pnl, 0));
    const profitFactor = totalLossPnl > 0 ? totalWinPnl / totalLossPnl : (totalWinPnl > 0 ? 999 : 0);

    const totalPnl = trades.reduce((sum, t) => sum + t.pnl, 0);
    const avgPnl = trades.length > 0 ? totalPnl / trades.length : 0;
    const avgDuration = trades.length > 0
      ? trades.reduce((sum, t) => sum + t.duration, 0) / trades.length
      : 0;

    // 计算资金曲线和最大回撤
    let equity = 0;
    let peak = 0;
    let maxDrawdown = 0;
    const equityCurve: number[] = [];
    const returns: number[] = [];

    for (const trade of trades) {
      equity += trade.pnl;
      equityCurve.push(equity);
      returns.push(trade.pnl);
      
      if (equity > peak) peak = equity;
      const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
      if (dd > maxDrawdown) maxDrawdown = dd;
    }

    // 计算 Sharpe Ratio (简化版)
    const avgReturn = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
    const stdReturn = returns.length > 1
      ? Math.sqrt(returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / (returns.length - 1))
      : 0;
    const sharpeRatio = stdReturn > 0 ? (avgReturn / stdReturn) * Math.sqrt(252) : 0;

    // 生成组合描述
    const nameMap = strategyEngine.getFactorNameToId();
    const reverseMap: Record<string, string> = {};
    for (const [name, info] of Object.entries(nameMap)) {
      reverseMap[info.id] = name;
    }

    const paramsDesc = factorIds
      .map(id => `${reverseMap[id] || id}(${params[id]})`)
      .join(' + ');

    const composition = factorIds
      .map(id => `${id}(${params[id]})`)
      .join(' + ');

    return {
      composition,
      params,
      paramsDesc,
      metrics: {
        signals: trades.length,
        wins,
        losses,
        winRate,
        profitFactor,
        totalPnl,
        avgPnl,
        maxDrawdown,
        sharpeRatio,
        avgDuration,
        equityCurve: equityCurve.length > 100
          ? equityCurve.filter((_, i) => i % Math.ceil(equityCurve.length / 100) === 0)
          : equityCurve,
      },
      trades,
    };
  }

  /**
   * 单策略回测 (用于详细查看)
   */
  async backtest(
    symbol: string,
    timeframe: '1m' | '5m' | '15m',
    days: number,
    composition: string,
    leverage: number,
    tpAtrMultiple: number,
    slAtrMultiple: number
  ): Promise<FuturesMiningResult> {
    // 解析 composition 字符串为因子和参数
    const parts = composition.split(' + ');
    const factors: { id: string; params: { start: number; end: number; step: number } }[] = [];
    
    for (const part of parts) {
      const match = part.match(/^([A-Z_]+)\(([0-9.]+)\)$/);
      if (match) {
        const [, id, val] = match;
        const value = parseFloat(val);
        factors.push({ id, params: { start: value, end: value, step: 1 } });
      }
    }

    const results = await this.mine({
      symbol,
      timeframe,
      days,
      factors,
      leverage,
      tpAtrMultiple,
      slAtrMultiple,
      target: { minWinRate: 0, minProfitFactor: 0 },
    });

    return results[0] || {
      composition,
      params: {},
      paramsDesc: composition,
      metrics: {
        signals: 0, wins: 0, losses: 0, winRate: 0, profitFactor: 0,
        totalPnl: 0, avgPnl: 0, maxDrawdown: 0, sharpeRatio: 0, avgDuration: 0,
        equityCurve: [],
      },
      trades: [],
    };
  }
}

export const futuresMiningService = FuturesMiningService.getInstance();
