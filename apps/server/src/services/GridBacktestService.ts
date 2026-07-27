import { klineSqliteService } from './KlineSqliteService.js';
import { log } from '../utils/logger.js';
import { 
  strategyEngine, 
  type Candle, 
  type Regime, 
  type Session, 
  type StrategyContext,
  type FactorDef 
} from './StrategyEngine.js';
import { 
  generateCombinations, 
  FACTOR_META,
  type FactorCombination 
} from './FactorCombinator.js';
import Database from 'better-sqlite3';
import path from 'path';

export interface MiningRequest {
  symbol: string;
  days: number;
  startDate?: string;  // YYYY-MM-DD, 可选 - 优先使用
  endDate?: string;    // YYYY-MM-DD, 可选 - 优先使用
  factors: {
    id: string;
    params: { start: number; end: number; step: number };
  }[];
  target: {
    minWinRate: number; // e.g. 60
    minSignals: number; // e.g. 20
  };
  // v5.0 新增: 智能组合配置
  maxFactorLevel?: number;  // 最大因子层级 (1-4), 默认3
  enabledFactors?: string[]; // 启用的因子列表, 空=全部
  // 持仓周期配置 - 支持 5m/10m/30m
  holdBars?: number;  // 持仓K线数, 默认10 (=10分钟), 5=5分钟, 30=30分钟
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
  // 时间分布 - 防止过拟合
  uniqueDays: number;        // 信号分布的独立天数
  daySpread: number;         // 天数覆盖率 (uniqueDays / totalDays)
  maxSignalsPerDay: number;  // 单日最大信号数 (越小越好)
  
  // 稳定性指标
  maxConsecutiveLoss: number;  // 最大连败次数
  maxDrawdown: number;         // 最大回撤 (百分比)
  profitFactor: number;        // 盈亏比 (总盈利/总亏损)
  
  // 综合评分 (0-100)
  qualityScore: number;
  
  // 质量标签
  flags: string[];  // 如 ['集中交易', '高回撤', '样本不足']
}

// 辅助因子统计
export interface FilterStats {
  id: string;           // 因子 ID
  name: string;         // 因子名称
  value: number;        // 因子参数
  winRate: number;      // 胜率
  signals: number;      // 信号数
  isCommon: boolean;    // 是否是交集因子 (所有高胜率策略都有)
}

export interface MiningResult {
  composition: string; // "RSI(14)>75 + ATR(14)>1.5x" - 保留用于显示
  params: Record<string, number>;
  paramsDesc: string;  // 参数描述: "RSI>70, BB上轨, 放量>1.5x"
  factorCount: number; // 因子数量: 1=单因子, 2=双因子, 3+=多因子
  structuredFactors: StructuredFactor[];  // 结构化因子列表 - 精确参数
  
  // v6.0: 主因子 + 可选辅助因子
  primaryFactor?: StructuredFactor;       // 主因子 (必须满足)
  alternativeFilters?: StructuredFactor[][]; // 可选辅助因子组 (满足任意一组即可)
  commonFilters?: StructuredFactor[];     // 交集因子 (所有高胜率策略都有的)
  filterStats?: FilterStats[];            // 辅助因子统计 (按胜率排序)
  
  regime?: string;     // 行情: BULLISH/BEARISH/SIDEWAYS
  session?: string;    // 时段: asia/europe/us/late
  holdBars?: number;   // 持仓周期: 5/10/30 (分钟)
  metrics: {
    signals: number;
    winRate: number;
    pnl: number;
    equityCurve: number[];
  };
  quality?: QualityMetrics;  // 质量评估
  trades: TradeDetail[]; // 交易详情列表
}

export interface GridSearchRequest {
  symbol: string;
  days: number;
  duration: number; // 持仓周期 (分钟)
  strategyType: 'RSI_REVERSAL' | 'VOLATILITY_HUNTER' | 'BOLLINGER_BREAKOUT' | 'VOLUME_SPIKE'; 
  params: {
    // RSI Params
    rsiPeriod?: { start: number; end: number; step: number };
    rsiThreshold?: { start: number; end: number; step: number };
    
    // Volatility Params
    atrMultiplier?: { start: number; end: number; step: number };
    momThreshold?: { start: number; end: number; step: number };

    // BB Params
    bbPeriod?: { start: number; end: number; step: number };
    bbWidth?: { start: number; end: number; step: number }; // Bandwidth threshold

    // Volume Params
    volRatio?: { start: number; end: number; step: number };
    bodyRatio?: { start: number; end: number; step: number };
  };
  filters: {
    sessions: Session[];
    regimes: Regime[];
  };
}

export interface GridResultPoint {
  params: Record<string, number>;
  metrics: {
    signals: number;
    winRate: number;
    pnl: number; // 简单的二元期权 PnL
    equityCurve: number[]; // 新增：资金曲线 (归一化)
  };
}

export class GridBacktestService {
  private static instance: GridBacktestService;
  private regimeCacheDb: Database.Database | null = null;

  private constructor() {
    this.initRegimeCacheDb();
    log.info('[GridBacktest] GridBacktestService initialized (using SQLite regime cache)');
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
        log.info(`[GridBacktest] Connected to regime cache: ${dbPath}`);
        return;
      } catch (e) {
        // 尝试下一个路径
      }
    }
    log.warn('[GridBacktest] Could not connect to regime cache database, will use calculated regime');
  }

  /**
   * 从 SQLite 缓存读取指定时间的行情
   */
  private getRegimeAtTime(symbol: string, timestampSec: number): Regime {
    if (!this.regimeCacheDb) return 'SIDEWAYS';
    
    try {
      const stmt = this.regimeCacheDb.prepare(`
        SELECT regime FROM regime_cache 
        WHERE symbol = ? AND timestamp <= ? 
        ORDER BY timestamp DESC 
        LIMIT 1
      `);
      const row = stmt.get(symbol, timestampSec) as any;
      return (row?.regime as Regime) || 'SIDEWAYS';
    } catch {
      return 'SIDEWAYS';
    }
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
      log.info(`[GridBacktest] Loaded ${regimeMap.size} regime records from cache`);
    } catch (e: any) {
      log.warn(`[GridBacktest] Failed to load regime cache: ${e.message}`);
    }
    return regimeMap;
  }

  static getInstance(): GridBacktestService {
    if (!GridBacktestService.instance) {
      GridBacktestService.instance = new GridBacktestService();
    }
    return GridBacktestService.instance;
  }

  private generateRange(config: { start: number; end: number; step: number }): number[] {
    const res: number[] = [];
    for (let v = config.start; v <= config.end; v += config.step) {
      res.push(Number(v.toFixed(2))); // 避免浮点精度问题
    }
    return res;
  }

  /**
   * 因子挖掘 (Strategy Mining)
   * 使用 strategyEngine 统一的因子库和回测逻辑
   * 
   * 支持两种时间范围指定方式:
   * 1. 指定 startDate + endDate (YYYY-MM-DD)
   * 2. 指定 days (从当前时间往前推)
   */
  async mine(req: MiningRequest): Promise<MiningResult[]> {
    const { symbol, days, startDate, endDate, factors, target } = req;
    
    // 1. Load Data - 优先使用 startDate/endDate，否则使用 days
    let startTime: number;
    let endTime: number;
    
    if (startDate && endDate) {
      // 使用指定的日期范围 (与 DeepSimService 一致)
      const startDateObj = new Date(startDate + 'T00:00:00Z');
      const endDateObj = new Date(endDate + 'T23:59:59Z');
      startTime = Math.floor(startDateObj.getTime() / 1000);
      endTime = Math.floor(endDateObj.getTime() / 1000);
      log.info(`[Miner] Using date range: ${startDate} ~ ${endDate}`);
    } else {
      // 使用 days (从当前时间往前推)
      endTime = Math.floor(Date.now() / 1000);
      startTime = endTime - (days * 24 * 3600);
      log.info(`[Miner] Using days: ${days} (from now)`);
    }
    
    // 预热数据量: 1440 根 1m K线 (24小时) + 50 根指标计算预热
    // 这是 NEAR_HIGH/NEAR_LOW 等因子正确计算所需的
    const WARMUP_BARS = 1440 + 50;
    const warmupStartTime = startTime - (WARMUP_BARS * 60);  // 每根 K线 60 秒
    const userStartTimeMs = startTime * 1000;  // 用户实际请求的开始时间 (毫秒)
    
    log.info(`[Miner] Loading warmup data from ${new Date(warmupStartTime * 1000).toISOString()}`);
    
    // KlineSqliteService 使用 BTCUSDT 格式
    const rawCandles = klineSqliteService.getKlinesByTimeRange(symbol, warmupStartTime, endTime);
    // regime cache 使用 BTC-USDT-SWAP 格式
    const okxSymbol = symbol === 'BTCUSDT' ? 'BTC-USDT-SWAP' : symbol === 'ETHUSDT' ? 'ETH-USDT-SWAP' : symbol;
    if (rawCandles.length === 0) throw new Error(`No data for ${symbol}`);
    const candles: Candle[] = rawCandles.map(c => ({ ...c, time: c.time * 1000 }));
    
    log.info(`[Miner] Loaded ${candles.length} candles (including ${WARMUP_BARS} warmup bars)`);

    // 2. 使用 strategyEngine 构建 Context (包含所有指标)
    const context = strategyEngine.buildContext(candles);
    
    // 3. 从 SQLite 缓存读取行情数据，覆盖 StrategyEngine 计算的值
    // 这样确保与实时触发使用相同的行情数据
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
        context.indicators['regime'][i] = regime;
      }
      log.info(`[Miner] Using SQLite regime cache (${regimeCache.size} records)`);
    } else {
      log.warn(`[Miner] No regime cache found, using calculated regime`);
    }
    
    // 调试日志: 输出 regime 分布
    const regimeCounts: Record<string, number> = {};
    const sessionCounts: Record<string, number> = {};
    for (let i = 50; i < candles.length; i++) {
      const r = context.indicators['regime'][i];
      regimeCounts[r] = (regimeCounts[r] || 0) + 1;
      const s = context.indicators['session'][i];
      sessionCounts[s] = (sessionCounts[s] || 0) + 1;
    }
    log.info(`[Miner] Regime distribution: ${JSON.stringify(regimeCounts)}`);
    log.info(`[Miner] Session distribution: ${JSON.stringify(sessionCounts)}`);

    // 3. 使用 strategyEngine 的因子库
    const FACTOR_LIB = strategyEngine.getFactorLibrary(context);
    
    // v5.0: 使用 FactorCombinator 的因子元数据代替硬编码列表
    
    // 行情选项 - 简化为3种 (v4.0)
    const regimeOptions = [
      'REGIME_BULLISH',   // 上涨行情
      'REGIME_BEARISH',   // 下跌行情
      'REGIME_SIDEWAYS',  // 震荡行情
    ];
    // 时段选项 - 增加 'NONE' 表示不过滤时段
    const sessionOptions = ['NONE', 'SESSION_ASIA', 'SESSION_EUROPE', 'SESSION_US', 'SESSION_LATE'];

    // 生成参数列表 (如果没有提供 factors，使用 FactorMeta 默认值)
    const factorParams: Record<string, number[]> = {};
    if (factors && factors.length > 0) {
      for (const f of factors) {
        const values: number[] = [];
        for (let v = f.params.start; v <= f.params.end; v += f.params.step) {
          values.push(Number(v.toFixed(2)));
        }
        factorParams[f.id] = values;
      }
    } else {
      // v5.0: 没有提供 factors 时，使用 FACTOR_META 的默认值
      for (const [fId, meta] of Object.entries(FACTOR_META)) {
        factorParams[fId] = [meta.defaultValue];
      }
      log.info(`[Miner] Using FACTOR_META defaults for ${Object.keys(FACTOR_META).length} factors`);
    }

    const results: MiningResult[] = [];
    // 持仓周期: 5 = 5分钟, 10 = 10分钟, 30 = 30分钟
    const holdBars = req.holdBars || 10;
    log.info(`[Miner] Using holdBars=${holdBars} (${holdBars} minutes)`);
    let totalTests = 0;

    // 回测并找到最佳行情+时段组合
    // 新增 structuredFactors 参数，精确传递因子参数
    const testWithBestContext = (
      baseComposition: string,
      baseParams: Record<string, number>,
      signalFn: (i: number) => number,
      factorCount: number = 1,
      paramsDesc: string = '',
      structuredFactors: StructuredFactor[] = []  // 新增：结构化因子
    ) => {
      let bestResult: MiningResult | null = null;
      let bestTrades: TradeDetail[] = [];
      let bestRegime: string = '';
      let bestSession: string = '';
      
      // 测试所有行情和时段的组合
      for (const regimeId of regimeOptions) {
        // 行情是必选的
        const regimeDef = FACTOR_LIB[regimeId];
        if (!regimeDef) continue;
        
        for (const sessionId of sessionOptions) {
          // 'NONE' 表示不过滤时段
          const sessionDef = sessionId !== 'NONE' ? FACTOR_LIB[sessionId] : null;
          if (sessionId !== 'NONE' && !sessionDef) continue;
          
          totalTests++;
          
          // 使用 strategyEngine.backtest() 的逻辑（内联实现以保持灵活性）
          // 传递 userStartTimeMs 过滤掉预热期的交易，与深度模拟保持一致
          const btResult = this.backtestInternal(
            context, holdBars,
            (i) => {
              // 行情是必选的过滤
              if (regimeDef.logic(i, context, 0) === 0) return 0;
              // 时段是可选的过滤
              if (sessionDef && sessionDef.logic(i, context, 0) === 0) return 0;
              return signalFn(i);
            },
            userStartTimeMs  // 过滤预热期
          );
          
          if (btResult.signals >= target.minSignals) {
            const winRate = (btResult.wins / btResult.signals) * 100;
            if (winRate >= target.minWinRate) {
              if (!bestResult || winRate > bestResult.metrics.winRate) {
                // 构建组合名称，行情必选，时段可选
                const sessionName = sessionDef ? ` | ${sessionDef.name}` : '';
                // 提取行情和时段的实际值
                bestRegime = regimeId.replace('REGIME_', '');
                bestSession = sessionId !== 'NONE' ? sessionId.replace('SESSION_', '').toLowerCase() : '';
                
                bestResult = {
                  composition: `${baseComposition} | ${regimeDef.name}${sessionName}`,
                  params: baseParams,
                  paramsDesc: paramsDesc || baseComposition,
                  factorCount,
                  structuredFactors,  // 结构化因子
                  regime: bestRegime,
                  session: bestSession,
                  holdBars,  // 持仓周期
                  metrics: { 
                    signals: btResult.signals, 
                    winRate, 
                    pnl: btResult.pnl, 
                    equityCurve: btResult.equityCurve 
                  },
                  trades: [],
                };
                bestTrades = btResult.trades;
              }
            }
          }
        }
      }
      
      if (bestResult) {
        bestResult.trades = bestTrades;
        results.push(bestResult);
      }
    };

    // =================================================================
    // v5.0: 使用智能因子组合器替代硬编码组合
    // 基于因子类别和互补规则自动生成有效组合
    // =================================================================
    
    const maxLevel = req.maxFactorLevel || 3;  // 默认3因子
    const enabledFactorIds = req.enabledFactors || Object.keys(factorParams);
    
    // 生成所有有效组合
    const combinations = generateCombinations(maxLevel, enabledFactorIds);
    log.info(`[Miner] Generated ${combinations.length} factor combinations (max level: ${maxLevel})`);
    
    // 遍历所有组合
    for (const combo of combinations) {
      // 获取组合中每个因子的参数值列表
      const factorValueLists: { id: string; values: number[] }[] = [];
      let hasAllFactors = true;
      
      for (const fId of combo.factors) {
        const def = FACTOR_LIB[fId];
        if (!def) {
          hasAllFactors = false;
          break;
        }
        
        // 优先使用用户指定的参数范围，否则使用默认值
        const values = factorParams[fId] || [FACTOR_META[fId]?.defaultValue || 0];
        factorValueLists.push({ id: fId, values });
      }
      
      if (!hasAllFactors) continue;
      
      // 根据因子数量简化参数组合 (避免组合爆炸)
      // - 单因子: 测试所有参数
      // - 双因子: 测试所有参数组合
      // - 三因子+: 只测试中间值和边界值
      const getTestValues = (values: number[], level: number): number[] => {
        if (level <= 2 || values.length <= 3) return values;
        // 对于3+因子，只取首、中、尾三个值
        const mid = Math.floor(values.length / 2);
        return [values[0], values[mid], values[values.length - 1]].filter((v, i, arr) => arr.indexOf(v) === i);
      };
      
      // 生成参数组合
      const testParamCombos: { id: string; value: number }[][] = [[]];
      for (const { id, values } of factorValueLists) {
        const testValues = getTestValues(values, combo.level);
        const newCombos: { id: string; value: number }[][] = [];
        for (const existing of testParamCombos) {
          for (const v of testValues) {
            newCombos.push([...existing, { id, value: v }]);
          }
        }
        testParamCombos.length = 0;
        testParamCombos.push(...newCombos);
      }
      
      // 测试每个参数组合
      for (const paramCombo of testParamCombos) {
        // 构建组合名称
        const compositionParts: string[] = [];
        const params: Record<string, number> = {};
        
        for (const { id, value } of paramCombo) {
          const def = FACTOR_LIB[id];
          if (def) {
            compositionParts.push(`${def.name}(${value})`);
            params[id] = value;
          }
        }
        
        const composition = compositionParts.join(' + ');
        
        // 构建信号函数
        const signalFn = (i: number): number => {
          let direction = 0;
          for (const { id, value } of paramCombo) {
            const def = FACTOR_LIB[id];
            if (!def) return 0;
            const res = def.logic(i, context, Math.abs(value));
            if (res === 0) return 0;  // 任一因子不满足则无信号
            if (res === 1 || res === -1) direction = res;  // 记录方向
            // res === 2 表示过滤因子通过，不改变方向
          }
          return direction;
        };
        
        testWithBestContext(
          composition,
          params,
          signalFn,
          combo.level,
          combo.description,
          paramCombo  // structuredFactors
        );
      }
    }

    // =================================================================
    // 精英策略模板 (保留)
    // =================================================================
    // 精英策略没有结构化因子，传空数组
    const eliteStrategies = this.getEliteStrategies(context);
    for (const strategy of eliteStrategies) {
      testWithBestContext(
        strategy.name,
        {},
        strategy.logic,
        strategy.factorCount,
        strategy.paramsDesc || strategy.name,
        []  // 精英策略没有结构化因子
      );
    }

    log.info(`[Miner] Tested ${totalTests} strategies (factors + elite templates)`);
    
    // --- E. 因子贡献度分析 ---
    // 找出高胜率策略的共同特征，合并相似策略
    const mergedResults = this.mergeAndAnalyze(results, target.minWinRate);
    
    // --- F. 质量评估 ---
    // 计算每个策略的质量分数，过滤低质量策略
    const totalDays = Math.ceil((endTime - startTime) / 86400);
    const qualityResults = mergedResults
      .map(r => this.evaluateQuality(r, totalDays))
      .filter(r => r.quality!.qualityScore >= 40);  // 过滤质量分<40的策略
    
    log.info(`[Miner] Quality filter: ${mergedResults.length} -> ${qualityResults.length} strategies`);
    
    // 按质量分*胜率综合排序
    return qualityResults.sort((a, b) => {
      const scoreA = a.quality!.qualityScore * a.metrics.winRate;
      const scoreB = b.quality!.qualityScore * b.metrics.winRate;
      return scoreB - scoreA;
    });
  }

  /**
   * 合并相似策略
   * 
   * 核心逻辑:
   * 1. 同一主因子+行情+时段 = 同一策略
   * 2. 合并所有辅助因子为一个策略 (显示多个可选辅助因子)
   * 3. 保留胜率最高的参数组合
   */
  private mergeAndAnalyze(results: MiningResult[], minWinRate: number): MiningResult[] {
    if (results.length === 0) return results;
    
    // 按 "主因子+行情+时段" 分组
    const groups = new Map<string, MiningResult[]>();
    
    for (const r of results) {
      const groupKey = this.extractFactorGroupKey(r);
      if (!groups.has(groupKey)) {
        groups.set(groupKey, []);
      }
      groups.get(groupKey)!.push(r);
    }
    
    const merged: MiningResult[] = [];
    
    for (const [groupKey, group] of groups.entries()) {
      if (group.length === 1) {
        merged.push(group[0]);
        continue;
      }
      
      // 多个相同主因子的策略，合并辅助因子
      const mergedResult = this.mergeStrategies(group, minWinRate);
      merged.push(mergedResult);
    }
    
    return merged.sort((a, b) => b.metrics.winRate - a.metrics.winRate);
  }
  
  /**
   * 合并同一主因子的多个策略
   * 
   * 输出:
   * - primaryFactor: 主因子 (必须满足)
   * - commonFilters: 交集因子 (所有高胜率策略都有的)
   * - alternativeFilters: 可选辅助因子 (OR 逻辑)
   * - filterStats: 每个辅助因子的胜率统计
   */
  private mergeStrategies(group: MiningResult[], minWinRate: number): MiningResult {
    // 1. 按胜率排序
    const sorted = group.sort((a, b) => b.metrics.winRate - a.metrics.winRate);
    const best = sorted[0];
    
    // 2. 提取主因子
    const primaryFactor = best.structuredFactors?.[0] || null;
    
    // 3. 从所有达标策略中收集辅助因子
    const qualifying = sorted.filter(r => r.metrics.winRate >= minWinRate);
    
    // 统计每个辅助因子的胜率和出现次数
    const filterStatsMap = new Map<string, {
      factor: StructuredFactor;
      winRates: number[];
      signals: number[];
      count: number;
    }>();
    
    for (const r of qualifying) {
      if (!r.structuredFactors || r.structuredFactors.length <= 1) continue;
      
      // 跳过主因子，统计辅助因子
      for (let i = 1; i < r.structuredFactors.length; i++) {
        const f = r.structuredFactors[i];
        const key = `${f.id}:${f.value}`;
        
        if (!filterStatsMap.has(key)) {
          filterStatsMap.set(key, {
            factor: f,
            winRates: [],
            signals: [],
            count: 0,
          });
        }
        const stats = filterStatsMap.get(key)!;
        stats.winRates.push(r.metrics.winRate);
        stats.signals.push(r.metrics.signals);
        stats.count++;
      }
    }
    
    // 4. 找交集因子 (出现在所有达标策略中)
    const qualifyingWithFilters = qualifying.filter(r => r.structuredFactors && r.structuredFactors.length > 1);
    const commonFilters: StructuredFactor[] = [];
    
    if (qualifyingWithFilters.length > 1) {
      for (const [key, stats] of filterStatsMap.entries()) {
        // 如果这个因子出现在所有达标策略中，它就是交集
        if (stats.count === qualifyingWithFilters.length) {
          commonFilters.push(stats.factor);
        }
      }
    }
    
    // 5. 构建辅助因子统计 (按胜率排序)
    const filterStats: FilterStats[] = [];
    for (const [key, stats] of filterStatsMap.entries()) {
      const avgWinRate = stats.winRates.reduce((a, b) => a + b, 0) / stats.winRates.length;
      const avgSignals = Math.round(stats.signals.reduce((a, b) => a + b, 0) / stats.signals.length);
      const isCommon = stats.count === qualifyingWithFilters.length && qualifyingWithFilters.length > 1;
      
      filterStats.push({
        id: stats.factor.id,
        name: this.getFactorDisplayName(stats.factor.id),
        value: stats.factor.value,
        winRate: Number(avgWinRate.toFixed(1)),
        signals: avgSignals,
        isCommon,
      });
    }
    filterStats.sort((a, b) => b.winRate - a.winRate);
    
    // 6. 收集所有辅助因子组 (去重)
    const alternativeFilters: StructuredFactor[][] = [];
    const seenFilterKeys = new Set<string>();
    
    for (const r of qualifying) {
      if (!r.structuredFactors || r.structuredFactors.length <= 1) continue;
      const filters = r.structuredFactors.slice(1);
      const filterKey = filters.map(f => `${f.id}:${f.value}`).join('|');
      
      if (!seenFilterKeys.has(filterKey)) {
        seenFilterKeys.add(filterKey);
        alternativeFilters.push(filters);
      }
    }
    
    // 7. 构建显示名称
    const mainFactorMatch = best.composition.split(' | ')[0].split(' + ')[0];
    const mainFactor = mainFactorMatch.trim();
    const compParts = best.composition.split(' | ');
    const regime = compParts[1] || '';
    const session = compParts[2] || '';
    
    // 8. 构建 composition
    let mergedComposition = mainFactor;
    
    // 如果有交集因子，优先显示
    if (commonFilters.length > 0) {
      const commonNames = commonFilters.map(f => this.getFactorDisplayName(f.id)).filter(n => !this.isWeakFilter(n));
      if (commonNames.length > 0) {
        mergedComposition += ` + ${commonNames.join(' + ')}`;
      }
    }
    
    // 显示剩余的可选因子
    const optionalFilters = filterStats.filter(f => !f.isCommon && !this.isWeakFilter(f.name));
    if (optionalFilters.length > 0) {
      if (optionalFilters.length <= 2) {
        mergedComposition += ` + [${optionalFilters.map(f => f.name).join(' / ')}]`;
      } else {
        mergedComposition += ` + [${optionalFilters.length}种可选]`;
      }
    }
    
    mergedComposition += regime ? ` | ${regime}` : '';
    mergedComposition += session ? ` | ${session}` : '';
    
    // 9. 计算指标
    const avgSignals = Math.round(qualifying.reduce((sum, r) => sum + r.metrics.signals, 0) / qualifying.length);
    
    // 10. 构建 paramsDesc - 显示效果最好的辅助因子
    let paramsDesc = mainFactor;
    if (commonFilters.length > 0) {
      paramsDesc += ` [必须: ${commonFilters.map(f => this.getFactorDisplayName(f.id)).slice(0, 3).join(', ')}]`;
    }
    if (optionalFilters.length > 0) {
      paramsDesc += ` [最佳: ${optionalFilters[0].name}(${optionalFilters[0].winRate}%)]`;
    }
    
    return {
      composition: mergedComposition,
      params: best.params,
      paramsDesc,
      factorCount: best.factorCount,
      structuredFactors: best.structuredFactors,
      
      // v6.0: 主因子 + 辅助因子
      primaryFactor: primaryFactor || undefined,
      commonFilters: commonFilters.length > 0 ? commonFilters : undefined,
      alternativeFilters: alternativeFilters.length > 0 ? alternativeFilters : undefined,
      filterStats: filterStats.length > 0 ? filterStats : undefined,
      
      regime: best.regime,
      session: best.session,
      holdBars: best.holdBars,
      metrics: {
        signals: avgSignals,
        winRate: best.metrics.winRate,
        pnl: best.metrics.pnl,
        equityCurve: best.metrics.equityCurve,
      },
      trades: best.trades,
    };
  }
  
  /**
   * 获取因子显示名称 (从 FACTOR_META 中查找)
   */
  private getFactorDisplayName(factorId: string): string {
    const meta = FACTOR_META[factorId];
    return meta?.name || factorId;
  }
  
  /**
   * 提取因子组合的 key (忽略参数值)
   * 
   * 去重策略:
   * 1. 归一化相似指标: Williams%R 和 Stoch 合并为 STOCH
   * 2. 忽略弱辅助因子: 通用过滤因子不参与去重 key
   * 3. 只用主因子分组: 相同主因子+行情+时段 = 同一策略
   */
  private extractFactorGroupKey(r: MiningResult): string {
    const parts = r.composition.split(' | ');
    const factorPart = parts[0] || '';
    const regime = parts[1] || '';
    const session = parts[2] || '';
    
    // 提取因子名称 (去掉参数值)
    const rawFactors = factorPart.split(' + ').map(f => {
      const match = f.match(/^([^(]+)/);
      return match ? match[1].trim() : f.trim();
    });
    
    // 归一化相似指标
    const normalizedFactors = rawFactors.map(f => this.normalizeFactorName(f));
    
    // 过滤弱辅助因子 (只保留主因子作为去重 key)
    const coreFactors = normalizedFactors.filter(f => !this.isWeakFilter(f));
    
    // 如果没有核心因子，保留第一个
    const keyFactors = coreFactors.length > 0 ? coreFactors : [normalizedFactors[0]];
    
    return `${keyFactors.sort().join('+')}|${regime}|${session}`;
  }
  
  /**
   * 归一化因子名称 - 合并相似指标
   */
  private normalizeFactorName(name: string): string {
    // Williams%R 和 Stoch 几乎一样，合并
    if (name.startsWith('Williams%R') || name.startsWith('Stoch')) {
      // 保留核心状态: 超卖/超买 + 企稳/回升/回落
      if (name.includes('超卖企稳') || name.includes('超卖回升')) return 'STOCH_超卖反转';
      if (name.includes('超买企稳') || name.includes('超买回落')) return 'STOCH_超买反转';
      if (name.includes('超卖')) return 'STOCH_超卖';
      if (name.includes('超买')) return 'STOCH_超买';
      if (name.includes('顺势做多')) return 'STOCH_顺势多';
      if (name.includes('顺势做空')) return 'STOCH_顺势空';
    }
    
    // Z-Score 归一化
    if (name.startsWith('Z-Score')) {
      if (name.includes('低位回升') || name.includes('低位企稳')) return 'ZSCORE_低位反转';
      if (name.includes('高位回落') || name.includes('高位企稳')) return 'ZSCORE_高位反转';
    }
    
    // CCI 归一化
    if (name.startsWith('CCI')) {
      if (name.includes('超卖企稳') || name.includes('超卖回升')) return 'CCI_超卖反转';
      if (name.includes('超买企稳') || name.includes('超买回落')) return 'CCI_超买反转';
    }
    
    // RSI 归一化
    if (name.startsWith('RSI')) {
      if (name.includes('超卖企稳') || name.includes('超卖回升')) return 'RSI_超卖反转';
      if (name.includes('超买企稳') || name.includes('超买回落')) return 'RSI_超买反转';
      if (name.includes('顺势做多')) return 'RSI_顺势多';
      if (name.includes('顺势做空')) return 'RSI_顺势空';
      if (name.includes('顶背离')) return 'RSI_顶背离';
      if (name.includes('底背离')) return 'RSI_底背离';
    }
    
    return name;
  }
  
  /**
   * 判断是否是弱辅助因子 (通用过滤，不足以区分策略)
   * 这些因子在去重时忽略，因为它们不改变策略的本质
   */
  private isWeakFilter(name: string): boolean {
    const weakFilters = [
      // 价格位置过滤 - 太通用
      '价格在VWAP', '价格在EMA',
      // 急涨急跌过滤 - 几乎所有策略都用
      '非急涨中', '非急跌中',
      // BB收窄 - 通用过滤
      'BB收窄',
      // ADX - 在去重时视为通用
      'ADX强趋势', 'ADX弱趋势',
      // 量能 - 通用过滤
      '放量', '缩量',
      // 波动率
      '高波动', '低波动',
    ];
    
    return weakFilters.some(wf => name.includes(wf));
  }
  
  /**
   * 从多个达标策略中选择最宽松参数的
   * 
   * 宽松定义:
   * - RSI/Stoch/CCI等超买卖: 阈值越接近50越宽松 (超卖<50 => 值越大越宽松; 超买>50 => 值越小越宽松)
   * - 插针/影线比: 倍数越小越宽松 (条件更容易触发)
   * - 距离类 (接近日高/日低): 距离越大越宽松
   * - 突破N根: N越小越宽松
   */
  private selectWidestParams(strategies: MiningResult[]): MiningResult {
    if (strategies.length === 1) return strategies[0];
    
    // 给每个策略计算“宽松度分数”
    const scored = strategies.map(s => {
      let widthScore = 0;
      
      for (const factor of (s.structuredFactors || [])) {
        const id = factor.id;
        const val = factor.value;
        
        // 根据因子类型计算宽松度
        if (this.isOversoldFactor(id)) {
          // 超卖类: 值越大越宽松 (如 RSI<35 比 RSI<25 宽松)
          widthScore += val;
        } else if (this.isOverboughtFactor(id)) {
          // 超买类: 值越小越宽松 (如 RSI>65 比 RSI>75 宽松)
          widthScore += (100 - val);
        } else if (this.isRatioFactor(id)) {
          // 比例类 (插针、影线): 值越小越宽松
          widthScore += (10 - val);  // 10作为参考上限
        } else if (this.isDistanceFactor(id)) {
          // 距离类: 值越大越宽松
          widthScore += val * 100;  // 距离一般是小数，放大
        } else if (this.isCountFactor(id)) {
          // 计数类 (N根): 值越小越宽松
          widthScore += (50 - val);
        } else {
          // 默认: 值越小越宽松
          widthScore += (100 - val);
        }
      }
      
      return { strategy: s, widthScore };
    });
    
    // 按宽松度排序，返回最宽松的
    scored.sort((a, b) => b.widthScore - a.widthScore);
    return scored[0].strategy;
  }
  
  /** 判断是否是超卖类因子 (RSI<X, Stoch<X等) */
  private isOversoldFactor(id: string): boolean {
    return /OVERSOLD|_LOW|REVERSAL_UP/.test(id);
  }
  
  /** 判断是否是超买类因子 */
  private isOverboughtFactor(id: string): boolean {
    return /OVERBOUGHT|_HIGH|REVERSAL_DOWN/.test(id);
  }
  
  /** 判断是否是比例类因子 (插针、影线等) */
  private isRatioFactor(id: string): boolean {
    return /PIN_|HAMMER|DOJI|ENGULF/.test(id);
  }
  
  /** 判断是否是距离类因子 */
  private isDistanceFactor(id: string): boolean {
    return /NEAR_|FIB_/.test(id);
  }
  
  /** 判断是否是计数类因子 */
  private isCountFactor(id: string): boolean {
    return /BREAKOUT_|CONSECUTIVE_|_DIV/.test(id);
  }
  
  /**
   * 评估策略质量
   * 
   * 评估维度:
   * 1. 时间分布 - 信号是否分散在不同天 (防止过拟合)
   * 2. 稳定性 - 连败次数、回撤、盈亏比
   * 3. 样本充足性 - 信号数量是否足够
   */
  private evaluateQuality(result: MiningResult, totalDays: number): MiningResult {
    const trades = result.trades;
    const signals = trades.length;
    
    if (signals === 0) {
      result.quality = {
        uniqueDays: 0,
        daySpread: 0,
        maxSignalsPerDay: 0,
        maxConsecutiveLoss: 0,
        maxDrawdown: 0,
        profitFactor: 0,
        qualityScore: 0,
        flags: ['无信号'],
      };
      return result;
    }
    
    // --- 1. 时间分布分析 ---
    const dayMap = new Map<string, number>();  // 每天的信号数
    for (const t of trades) {
      const day = new Date(t.entryTime).toISOString().slice(0, 10);
      dayMap.set(day, (dayMap.get(day) || 0) + 1);
    }
    
    const uniqueDays = dayMap.size;
    const daySpread = uniqueDays / Math.max(totalDays, 1);
    const maxSignalsPerDay = Math.max(...dayMap.values());
    
    // --- 2. 稳定性分析 ---
    // 连败次数
    let maxConsecutiveLoss = 0;
    let currentLossStreak = 0;
    for (const t of trades) {
      if (t.result === 'LOSS') {
        currentLossStreak++;
        maxConsecutiveLoss = Math.max(maxConsecutiveLoss, currentLossStreak);
      } else {
        currentLossStreak = 0;
      }
    }
    
    // 最大回撤
    let peak = 0;
    let equity = 0;
    let maxDrawdown = 0;
    for (const t of trades) {
      equity += t.pnl;
      if (equity > peak) peak = equity;
      const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
      maxDrawdown = Math.max(maxDrawdown, dd);
    }
    
    // 盈亏比
    const totalProfit = trades.filter(t => t.result === 'WIN').reduce((sum, t) => sum + t.pnl, 0);
    const totalLoss = Math.abs(trades.filter(t => t.result === 'LOSS').reduce((sum, t) => sum + t.pnl, 0));
    const profitFactor = totalLoss > 0 ? totalProfit / totalLoss : totalProfit > 0 ? 10 : 0;
    
    // --- 3. 质量标签 ---
    const flags: string[] = [];
    
    // 集中交易检测: 单日信号占总信号 > 30%
    if (maxSignalsPerDay / signals > 0.3) {
      flags.push('集中交易');
    }
    
    // 高回撤: > 50%
    if (maxDrawdown > 50) {
      flags.push('高回撤');
    }
    
    // 连败过多: > 4次
    if (maxConsecutiveLoss > 4) {
      flags.push('连败过多');
    }
    
    // 样本不足: 独立天数 < 5 且信号数 < 15
    if (uniqueDays < 5 && signals < 15) {
      flags.push('样本不足');
    }
    
    // 分布不均: 天数覆盖率 < 20%
    if (daySpread < 0.2) {
      flags.push('分布不均');
    }
    
    // --- 4. 综合评分 (0-100) ---
    let qualityScore = 100;
    
    // 时间分布扣分 (最多扣40分)
    // 天数覆盖率 < 30% 扣分
    if (daySpread < 0.3) {
      qualityScore -= Math.min(40, (0.3 - daySpread) * 100);
    }
    // 单日信号占比 > 20% 扣分
    const dailyConcentration = maxSignalsPerDay / signals;
    if (dailyConcentration > 0.2) {
      qualityScore -= Math.min(20, (dailyConcentration - 0.2) * 50);
    }
    
    // 稳定性扣分 (最多扣40分)
    // 连败 > 3 次扣分
    if (maxConsecutiveLoss > 3) {
      qualityScore -= Math.min(15, (maxConsecutiveLoss - 3) * 5);
    }
    // 回撤 > 30% 扣分
    if (maxDrawdown > 30) {
      qualityScore -= Math.min(15, (maxDrawdown - 30) * 0.5);
    }
    // 盈亏比 < 1.5 扣分
    if (profitFactor < 1.5) {
      qualityScore -= Math.min(10, (1.5 - profitFactor) * 10);
    }
    
    // 样本量扣分 (最多扣20分)
    // 独立天数 < 7 扣分
    if (uniqueDays < 7) {
      qualityScore -= Math.min(10, (7 - uniqueDays) * 2);
    }
    // 信号数 < 20 扣分
    if (signals < 20) {
      qualityScore -= Math.min(10, (20 - signals) * 0.5);
    }
    
    qualityScore = Math.max(0, Math.round(qualityScore));
    
    result.quality = {
      uniqueDays,
      daySpread: Number(daySpread.toFixed(2)),
      maxSignalsPerDay,
      maxConsecutiveLoss,
      maxDrawdown: Number(maxDrawdown.toFixed(1)),
      profitFactor: Number(profitFactor.toFixed(2)),
      qualityScore,
      flags,
    };
    
    return result;
  }

  /**
   * 内部回测函数 - 与 strategyEngine.backtest() 逻辑一致
   * 使用 10 bar 冷却机制 (10分钟，同一策略10分钟内只触发一次)
   * 
   * @param userStartTimeMs 可选，用户请求的开始时间(毫秒)，用于过滤掉预热期交易
   */
  private backtestInternal(
    ctx: StrategyContext,
    holdBars: number,
    signalFn: (i: number) => number,
    userStartTimeMs?: number  // 过滤预热期
  ): { signals: number; wins: number; pnl: number; equityCurve: number[]; trades: TradeDetail[] } {
    const { closes, times } = ctx;
    const length = closes.length;
    
    let signals = 0, wins = 0, pnl = 0;
    const equityCurve: number[] = [];
    const trades: TradeDetail[] = [];
    
    const COOLDOWN_BARS = 10;  // 10分钟冷却
    let lastSignalBar = -COOLDOWN_BARS - 1;

    for (let i = 50; i < length - holdBars; i++) {
      if (i - lastSignalBar < COOLDOWN_BARS) continue;
      
      // 如果指定了 userStartTimeMs，跳过预热期的信号
      if (userStartTimeMs && times[i] < userStartTimeMs) continue;
      
      const res = signalFn(i);
      if (res !== 0) {
        signals++;
        lastSignalBar = i;
        
        const entry = closes[i];
        const exit = closes[i + holdBars];
        const pricePnl = res === 1 ? (exit - entry) : (entry - exit);
        const isWin = pricePnl > 0;
        const tradePnl = isWin ? 0.8 : -1.0;
        
        if (isWin) { wins++; pnl += 0.8; }
        else { pnl -= 1.0; }
        
        trades.push({
          entryTime: times[i],
          entryPrice: entry,
          exitTime: times[i + holdBars],
          exitPrice: exit,
          direction: res === 1 ? 'CALL' : 'PUT',
          result: isWin ? 'WIN' : 'LOSS',
          pnl: tradePnl,
        });
        
        if (signals % 5 === 0) equityCurve.push(Number(pnl.toFixed(2)));
      }
    }
    
    if (equityCurve.length === 0 || equityCurve[equityCurve.length - 1] !== Number(pnl.toFixed(2))) {
      equityCurve.push(Number(pnl.toFixed(2)));
    }
    
    return { signals, wins, pnl, equityCurve, trades };
  }

  /**
   * 精英策略模板 - 使用 StrategyEngine 的统一实现
   */
  private getEliteStrategies(ctx: StrategyContext): Array<{ 
    name: string; 
    factorCount: number; 
    paramsDesc?: string; 
    logic: (i: number) => number 
  }> {
    return strategyEngine.getEliteStrategies(ctx);
  }

  /**
   * 执行网格搜索 (自动分组: 按时段/行情拆分)
   * 使用 strategyEngine 构建 Context 和 Regime
   */
  async run(req: GridSearchRequest): Promise<Record<string, GridResultPoint[]>> {
    const { symbol, days, params } = req;
    
    // 1. Load Data
    const endTime = Math.floor(Date.now() / 1000);
    const startTime = endTime - (days * 24 * 3600);
    
    log.info(`[Grid] Loading ${symbol} data from ${new Date(startTime*1000).toISOString()}...`);
    
    // KlineSqliteService 使用 BTCUSDT 格式
    const rawCandles = klineSqliteService.getKlinesByTimeRange(symbol, startTime, endTime);
    if (rawCandles.length === 0) {
      throw new Error(`No data found for ${symbol}`);
    }

    const candles: Candle[] = rawCandles.map(c => ({ ...c, time: c.time * 1000 }));
    
    // 2. 使用 strategyEngine 构建 Context (包含 Regime 和 Session)
    const context = strategyEngine.buildContext(candles);
    const closes = context.closes;
    const volumes = context.volumes;

    // 3. Pre-calculate Indicators (for grid search)
    const indicatorCache: Record<string, number[]> = {};
    const highs = context.highs;
    const lows = context.lows;

    const getRSI = (period: number) => {
      const key = `rsi_${period}`;
      if (!indicatorCache[key]) {
        indicatorCache[key] = context.indicators['rsi']; // 使用 context 中已计算的
      }
      return indicatorCache[key];
    };

    const getATR = (period: number) => {
      const key = `atr_${period}`;
      if (!indicatorCache[key]) {
        indicatorCache[key] = context.indicators['atr'];
      }
      return indicatorCache[key];
    };

    const getBB = () => {
      return {
        upper: context.indicators['bb_upper'],
        lower: context.indicators['bb_lower'],
        middle: context.indicators['bb_middle'],
      };
    };

    const getVolumeRatio = () => {
      const key = 'vol_ratio';
      if (!indicatorCache[key]) {
        const ratios: number[] = [];
        for(let i = 0; i < volumes.length; i++) {
          if (i < 20) { ratios.push(1); continue; }
          const avg = volumes.slice(i-20, i).reduce((a,b) => a+b, 0) / 20;
          ratios.push(avg > 0 ? volumes[i] / avg : 1);
        }
        indicatorCache[key] = ratios;
      }
      return indicatorCache[key];
    };

    // 4. Grid Search (Grouped)
    const groupedResults: Record<string, GridResultPoint[]> = {
      '全部': [], '亚盘': [], '欧盘': [], '美盘': [], '震荡': [], '趋势': []
    };

    let xRange: number[] = []; 
    let yRange: number[] = []; 
    let strategyLogic: (i: number, x: number, y: number, cache: any) => number = () => 0;
    
    // ---------------- RSI ----------------
    if (req.strategyType === 'RSI_REVERSAL') {
      xRange = params.rsiPeriod ? this.generateRange(params.rsiPeriod) : [14];
      yRange = params.rsiThreshold ? this.generateRange(params.rsiThreshold) : [70];
      getRSI(14);
      
      strategyLogic = (i, p, t, _) => {
        const rsiVal = context.indicators['rsi'][i];
        if (rsiVal > t) return -1;
        if (rsiVal < (100 - t)) return 1;
        return 0;
      };
    } 
    // ---------------- ATR Volatility ----------------
    else if (req.strategyType === 'VOLATILITY_HUNTER') {
      xRange = params.atrMultiplier ? this.generateRange(params.atrMultiplier) : [1.2];
      yRange = params.momThreshold ? this.generateRange(params.momThreshold) : [0.3];
      const atr = getATR(14);
      
      strategyLogic = (i, mul, momThr, _) => {
        if (i < 5) return 0;
        const curAtr = atr[i];
        const prevAtr = atr[i-1];
        if (curAtr > prevAtr * mul) {
          const mom5 = ((closes[i] - closes[i-5]) / closes[i-5]) * 100;
          if (mom5 < -momThr) return 1; 
          if (mom5 > momThr) return -1;
        }
        return 0;
      };
    }
    // ---------------- Bollinger Breakout ----------------
    else if (req.strategyType === 'BOLLINGER_BREAKOUT') {
      xRange = params.bbPeriod ? this.generateRange(params.bbPeriod) : [20];
      yRange = params.bbWidth ? this.generateRange(params.bbWidth) : [5];
      const bb = getBB();

      strategyLogic = (i, p, w, _) => {
        const upper = bb.upper[i];
        const lower = bb.lower[i];
        const middle = bb.middle[i];
        if (!middle || middle === 0) return 0;
        
        const width = (upper - lower) / middle * 100;
        const close = closes[i];
        
        if (width > w) {
          if (close > upper) return -1;
          if (close < lower) return 1;
        }
        return 0;
      };
    }
    // ---------------- Volume Spike ----------------
    else if (req.strategyType === 'VOLUME_SPIKE') {
      xRange = params.volRatio ? this.generateRange(params.volRatio) : [2.0];
      yRange = params.bodyRatio ? this.generateRange(params.bodyRatio) : [0.6];
      const volRatio = getVolumeRatio();

      strategyLogic = (i, vRatio, bRatio, _) => {
        if (i < 1) return 0;
        const vr = volRatio[i];
        const open = context.opens[i];
        const close = closes[i];
        const high = highs[i];
        const low = lows[i];
        const range = high - low;
        const body = Math.abs(close - open);
        
        if (vr > vRatio && range > 0 && (body/range) > bRatio) {
          if (close > open) return -1;
          else return 1;
        }
        return 0;
      };
    }

    // Helper: Run Logic
    const runSubset = (indices: number[], x: number, y: number) => {
      let signals = 0;
      let wins = 0;
      let equity = 0;
      const equityCurve: number[] = [];
      const holdBars = Math.floor(req.duration || 10);

      for (const i of indices) {
        if (i >= candles.length - holdBars) continue;
        
        const signal = strategyLogic(i, x, y, null);

        if (signal !== 0) {
          signals++;
          const entry = candles[i].close;
          const exit = candles[i + holdBars].close;
          const pnl = signal === 1 ? (exit - entry) : (entry - exit);
          
          if (pnl > 0) { wins++; equity += 0.8; }
          else { equity -= 1.0; }
          
          if (signals % 5 === 0) equityCurve.push(Number(equity.toFixed(2)));
        }
      }

      if (signals > 0) {
        if (equityCurve[equityCurve.length-1] !== Number(equity.toFixed(2))) {
          equityCurve.push(Number(equity.toFixed(2)));
        }
        return {
          params: { period: x, threshold: y },
          metrics: { signals, winRate: (wins / signals) * 100, pnl: equity, equityCurve }
        };
      }
      return null;
    };

    // Pre-group indices using context.indicators with HMM regimes
    const groups: Record<string, number[]> = {
      '全部': [], '亚盘': [], '欧盘': [], '美盘': [], '震荡': [], '趋势': []
    };
    const startIdx = 50; 
    for (let i = startIdx; i < candles.length - 5; i++) {
      const regime = context.indicators['regime'][i];
      const session = context.indicators['session'][i];
      
      groups['全部'].push(i);
      if (session === 'asia') groups['亚盘'].push(i);
      else if (session === 'europe') groups['欧盘'].push(i);
      else if (session === 'us' || session === 'late') groups['美盘'].push(i);
      // HMM 行情类型分组: 震荡类 vs 趋势类
      if (regime === 'Squeeze' || regime === 'Range') groups['震荡'].push(i);
      else if (regime === 'Weak Trend' || regime === 'Strong Trend') groups['趋势'].push(i);
    }

    // Iterate X (Period/Mult) and Y (Threshold)
    for (const x of xRange) {
      for (const y of yRange) {
        for (const [key, indices] of Object.entries(groups)) {
          if (indices.length === 0) continue;
          const res = runSubset(indices, x, y);
          if (res) groupedResults[key].push(res);
        }
      }
    }
    
    return groupedResults;
  }
}

export const gridBacktestService = GridBacktestService.getInstance();
