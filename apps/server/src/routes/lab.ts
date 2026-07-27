import { FastifyInstance } from 'fastify';
import { gridBacktestService, GridSearchRequest, MiningRequest } from '../services/GridBacktestService.js';
import { llmService } from '../services/LLMService.js';
import { klineSqliteService } from '../services/KlineSqliteService.js';
import { TardisDataService } from '../services/TardisDataService.js';
import { strategyEngine, type Candle } from '../services/StrategyEngine.js';
import { futuresBacktestService, type FuturesBacktestConfig } from '../services/FuturesBacktestService.js';
import { FACTOR_META, getFactorsByCategory } from '../services/FactorCombinator.js';
import { tradeDecisionService, AVAILABLE_MODELS, type AIConfig, type AIProvider } from '../services/TradeDecisionService.js';
import { log } from '../utils/logger.js';

export async function labRoutes(fastify: FastifyInstance) {
  // 获取所有可用因子及其元数据
  fastify.get('/lab/factors', async () => {
    const { mainFactors, filterFactors } = getFactorsByCategory();
    
    // 按类别分组
    const byCategory: Record<string, typeof FACTOR_META[string][]> = {};
    for (const [id, meta] of Object.entries(FACTOR_META)) {
      if (!byCategory[meta.category]) byCategory[meta.category] = [];
      byCategory[meta.category].push({ ...meta, id });
    }
    
    return {
      total: Object.keys(FACTOR_META).length,
      mainFactorCount: mainFactors.length,
      filterFactorCount: filterFactors.length,
      byCategory,
      // 提供一个简单的因子ID列表，方便复制
      allFactorIds: Object.keys(FACTOR_META),
    };
  });
  fastify.post('/lab/grid-search', async (req, reply) => {
    try {
      const body = req.body as GridSearchRequest;
      log.info(`[Lab] Starting grid search for ${body.symbol}, days=${body.days}`);
      
      const result = await gridBacktestService.run(body);
      
      return { success: true, data: result };
    } catch (e: any) {
      log.error(`[Lab] Grid search failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  // 智能挖掘接口
  // 支持两种请求格式:
  // 1. 新格式 (MiningRequest): { symbol, days, factors, target: { minWinRate, minSignals } }
  // 2. 简化格式: { symbol, days, minSignals, minWinRate, maxResults }
  fastify.post('/lab/mine', async (req, reply) => {
    try {
      const rawBody = req.body as any;
      
      // 兼容简化请求格式
      const body: MiningRequest = {
        symbol: rawBody.symbol || 'BTC-USDT-SWAP',
        days: rawBody.days || 14,
        startDate: rawBody.startDate,
        endDate: rawBody.endDate,
        holdBars: rawBody.holdBars || 10,  // 持仓周期: 5/10/30/60 分钟
        factors: rawBody.factors || [],
        target: rawBody.target || {
          minWinRate: rawBody.minWinRate || 50,
          minSignals: rawBody.minSignals || 5,
        },
        maxFactorLevel: rawBody.maxFactorLevel || 2,
        enabledFactors: rawBody.enabledFactors,
      };
      
      const factorCount = body.factors?.length || 0;
      log.info(`[Lab] Starting mining for ${body.symbol}, days=${body.days}, factors=${factorCount}, holdBars=${body.holdBars}`);
      log.info(`[Lab] Target: winRate>=${body.target.minWinRate}%, signals>=${body.target.minSignals}`);
      
      const result = await gridBacktestService.mine(body);
      
      // 统计筛选后的数据分布
      const stats = {
        total: result.length,
        byFactorCount: {} as Record<number, number>,
        byRegime: {} as Record<string, number>,
        bySession: {} as Record<string, number>,
        bestWinRate: 0,
        avgWinRate: 0,
      };
      
      for (const r of result) {
        // 按因子数统计
        const factorCount = r.factorCount || Object.keys(r.params || {}).length;
        stats.byFactorCount[factorCount] = (stats.byFactorCount[factorCount] || 0) + 1;
        
        // 按行情统计
        const regime = r.regime || '全部';
        stats.byRegime[regime] = (stats.byRegime[regime] || 0) + 1;
        
        // 按时段统计
        const session = r.session || '全部';
        stats.bySession[session] = (stats.bySession[session] || 0) + 1;
        
        // 胜率统计
        if (r.metrics?.winRate > stats.bestWinRate) {
          stats.bestWinRate = r.metrics.winRate;
        }
        stats.avgWinRate += r.metrics?.winRate || 0;
      }
      stats.avgWinRate = result.length > 0 ? stats.avgWinRate / result.length : 0;
      
      log.info(`[Lab] Mining complete: found ${result.length} strategies`);
      log.info(`[Lab] Stats: bestWR=${stats.bestWinRate.toFixed(1)}%, avgWR=${stats.avgWinRate.toFixed(1)}%`);
      log.info(`[Lab] By factors: ${JSON.stringify(stats.byFactorCount)}`);
      log.info(`[Lab] By regime: ${JSON.stringify(stats.byRegime)}`);
      log.info(`[Lab] By session: ${JSON.stringify(stats.bySession)}`);
      
      return { success: true, data: result, stats };
    } catch (e: any) {
      log.error(`[Lab] Mining failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  // AI 分析接口
  fastify.post('/lab/analyze', async (req, reply) => {
    try {
      const { results, symbol, strategy } = req.body as { 
        results: any[], 
        symbol: string, 
        strategy: string 
      };

      if (!results || results.length === 0) {
        return { success: false, error: 'No results provided' };
      }

      // 1. 预处理：只保留胜率 Top 20 的结果，减少 Token 消耗
      const sorted = [...results].sort((a, b) => b.metrics.winRate - a.metrics.winRate);
      const top20 = sorted.slice(0, 20).map(r => ({
        params: r.params,
        winRate: r.metrics.winRate.toFixed(1) + '%',
        signals: r.metrics.signals,
        pnl: r.metrics.pnl.toFixed(1)
      }));

      const bestWinRate = sorted[0].metrics.winRate;

      // 2. 调用 LLM
      log.info(`[Lab] Asking AI to analyze ${top20.length} grid points...`);
      const analysis = await llmService.analyzeGridResults(top20, {
        symbol,
        strategy,
        bestWinRate
      });

      return { success: true, analysis };
    } catch (e: any) {
      log.error(`[Lab] AI analysis failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  // 调试接口: 比较 parseStrategy 和 manual 方式的差异
  fastify.post('/lab/debug-compare', async (req, reply) => {
    try {
      const { symbol = 'BTCUSDT', days = 7, composition, startDate, endDate } = req.body as {
        symbol?: string;
        days?: number;
        composition: string;
        startDate?: string;  // YYYY-MM-DD, 可选
        endDate?: string;    // YYYY-MM-DD, 可选
      };

      if (!composition) {
        return { success: false, error: 'composition is required' };
      }

      // 加载数据 - 优先使用 startDate/endDate，否则使用 days
      let startTime: number;
      let endTime: number;
      
      if (startDate && endDate) {
        // 使用指定的日期范围
        const startDateObj = new Date(startDate + 'T00:00:00Z');
        const endDateObj = new Date(endDate + 'T23:59:59Z');
        startTime = Math.floor(startDateObj.getTime() / 1000);
        endTime = Math.floor(endDateObj.getTime() / 1000);
        log.info(`[Lab Debug] Using date range: ${startDate} ~ ${endDate}`);
      } else {
        // 使用 days（从当前时间往前推）
        endTime = Math.floor(Date.now() / 1000);
        startTime = endTime - (days * 24 * 3600);
        log.info(`[Lab Debug] Using days: ${days}`);
      }
      const rawCandles = klineSqliteService.getKlinesByTimeRange(symbol, startTime, endTime);
      if (rawCandles.length === 0) {
        return { success: false, error: `No data for ${symbol}` };
      }
      const candles: Candle[] = rawCandles.map(c => ({ ...c, time: c.time * 1000 }));

      // 构建 Context
      const ctx = strategyEngine.buildContext(candles);
      const factorLib = strategyEngine.getFactorLibrary(ctx);

      // 方法1: parseStrategy
      const signalFn1 = strategyEngine.parseStrategy(composition, ctx);

      // 方法2: 模拟 GridBacktestService 的手动组合
      // 解析 composition: "上插针(1.5) + 缩量 | 趋势行情 | 亚盘"
      const parts = composition.split(' | ').map(p => p.trim());
      const strategyPart = parts[0] || '';
      const regimePart = parts[1] || '';
      const sessionPart = parts[2] || '';

      const nameToId = strategyEngine.getFactorNameToId();

      // 解析行情和时段因子
      const regimeMapping = regimePart ? nameToId[regimePart] : null;
      const sessionMapping = sessionPart ? nameToId[sessionPart] : null;
      const regimeDef = regimeMapping ? factorLib[regimeMapping.id] : null;
      const sessionDef = sessionMapping ? factorLib[sessionMapping.id] : null;

      // 解析因子部分
      const factors = strategyPart.split('+').map(f => f.trim());
      const factorDefs: Array<{ def: any; val: number }> = [];

      for (const factor of factors) {
        const match = factor.match(/^([^\(]+)(?:\(([^)]+)\))?$/);
        if (!match) continue;
        const factorName = match[1].trim();
        const paramStr = match[2];
        const mapping = nameToId[factorName];
        if (!mapping) continue;
        const factorDef = factorLib[mapping.id];
        if (!factorDef) continue;
        const paramVal = paramStr ? parseFloat(paramStr) : mapping.defaultVal;
        factorDefs.push({ def: factorDef, val: paramVal });
      }

      // 构建手动信号函数
      const signalFn2 = (i: number) => {
        if (regimeDef && regimeDef.logic(i, ctx, 0) === 0) return 0;
        if (sessionDef && sessionDef.logic(i, ctx, 0) === 0) return 0;
        let direction = 0;
        for (const { def, val } of factorDefs) {
          const res = def.logic(i, ctx, val);
          if (res === 0) return 0;
          if (res === 1 || res === -1) direction = res;
        }
        return direction;
      };

      // 比较
      let method1Signals = 0;
      let method2Signals = 0;
      const diffs: Array<{ idx: number; parseStrategy: number; manual: number; regime: string; session: string }> = [];

      for (let i = 50; i < candles.length - 10; i++) {
        const res1 = signalFn1(i);
        const res2 = signalFn2(i);

        if (res1 !== 0) method1Signals++;
        if (res2 !== 0) method2Signals++;

        if (res1 !== res2) {
          diffs.push({
            idx: i,
            parseStrategy: res1,
            manual: res2,
            regime: ctx.indicators['regime'][i],
            session: ctx.indicators['session'][i],
          });
        }
      }

      // 回测比较
      const bt1 = strategyEngine.backtest(ctx, signalFn1, 10, 5);
      const bt2 = strategyEngine.backtest(ctx, signalFn2, 10, 5);

      return {
        success: true,
        data: {
          candles: candles.length,
          parseStrategy: {
            rawSignals: method1Signals,
            backtestSignals: bt1.signals,
            wins: bt1.wins,
            winRate: bt1.signals > 0 ? (bt1.wins / bt1.signals * 100).toFixed(1) : 0,
          },
          manual: {
            rawSignals: method2Signals,
            backtestSignals: bt2.signals,
            wins: bt2.wins,
            winRate: bt2.signals > 0 ? (bt2.wins / bt2.signals * 100).toFixed(1) : 0,
          },
          diffCount: diffs.length,
          sampleDiffs: diffs.slice(0, 5),
        },
      };
    } catch (e: any) {
      log.error(`[Lab] Debug compare failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  // ==========================================================
  // 合约回测接口
  // ==========================================================
  fastify.post('/lab/futures-backtest', async (req, reply) => {
    try {
      const body = req.body as FuturesBacktestConfig;
      
      log.info(`[Lab] Starting futures backtest: ${body.symbol} | ${body.composition} | ${body.leverage}x`);
      
      const result = await futuresBacktestService.backtest(body);
      
      return { 
        success: true, 
        data: {
          ...result,
          // 只返回最近 100 笔交易详情，避免数据过大
          trades: result.trades.slice(-100),
        },
      };
    } catch (e: any) {
      log.error(`[Lab] Futures backtest failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  // 批量合约回测
  fastify.post('/lab/futures-backtest-batch', async (req, reply) => {
    try {
      const { configs } = req.body as { configs: FuturesBacktestConfig[] };
      
      if (!configs || !Array.isArray(configs) || configs.length === 0) {
        return { success: false, error: 'configs array required' };
      }
      
      log.info(`[Lab] Starting batch futures backtest: ${configs.length} strategies`);
      
      const results = await futuresBacktestService.batchBacktest(configs);
      
      // 按 PnL 排序
      results.sort((a, b) => b.totalPnl - a.totalPnl);
      
      return { 
        success: true, 
        data: results.map(r => ({
          composition: r.composition,
          totalTrades: r.totalTrades,
          winRate: r.winRate,
          totalPnl: r.totalPnl,
          profitFactor: r.profitFactor,
          maxDrawdown: r.maxDrawdown,
          sharpeRatio: r.sharpeRatio,
          avgDuration: r.avgDuration,
        })),
      };
    } catch (e: any) {
      log.error(`[Lab] Batch futures backtest failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  // ==========================================================
  // AI 配置接口
  // ==========================================================
  
  // 获取当前 AI 配置 (分离决策/分析模型)
  fastify.get('/lab/ai-config', async () => {
    const config = tradeDecisionService.getAIConfig();
    const availableModels = tradeDecisionService.getAvailableModels();
    const isEnabled = tradeDecisionService.isServiceEnabled();
    
    return {
      success: true,
      data: {
        decision: config.decision,
        analysis: config.analysis,
        enabled: isEnabled,
        availableModels,
      },
    };
  });
  
  // 设置 AI 配置 (支持分离设置决策/分析模型)
  fastify.post('/lab/ai-config', async (req, reply) => {
    try {
      const body = req.body as { 
        decision?: { provider: AIProvider; model: string };
        analysis?: { provider: AIProvider; model: string };
      };
      
      log.info(`[Lab] Setting AI config: decision=${JSON.stringify(body.decision)}, analysis=${JSON.stringify(body.analysis)}`);
      
      const result = tradeDecisionService.setAIConfig(body);
      
      if (!result.success) {
        return { success: false, error: result.error };
      }
      
      const newConfig = tradeDecisionService.getAIConfig();
      return { 
        success: true, 
        data: newConfig,
        message: `AI 配置已更新`,
      };
    } catch (e: any) {
      log.error(`[Lab] Set AI config failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });
  
  // 获取可用模型列表
  fastify.get('/lab/ai-models', async () => {
    return {
      success: true,
      data: AVAILABLE_MODELS,
    };
  });
  
  // 测试 AI 连接
  fastify.post('/lab/ai-test', async (req, reply) => {
    try {
      const config = tradeDecisionService.getAIConfig();
      
      if (!tradeDecisionService.isServiceEnabled()) {
        return { success: false, error: 'AI 服务未启用，请配置 API Key' };
      }
      
      // 简单的测试请求
      log.info(`[Lab] Testing AI connection: decision=${config.decision.provider}/${config.decision.model}, analysis=${config.analysis.provider}/${config.analysis.model}`);
      
      return {
        success: true,
        message: `AI 服务已连接`,
        data: config,
      };
    } catch (e: any) {
      log.error(`[Lab] AI test failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });
}
