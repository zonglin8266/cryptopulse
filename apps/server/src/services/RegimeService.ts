/**
 * RegimeService - AI 宏观定调与熔断检测服务 (The Macro Engine)
 * 
 * Tasks 8, 10, 11 Integrated: Advanced Intelligence & Strategy Layer
 * 
 * 职责:
 * 1. AI Regime Analysis - 每 15 分钟分析大趋势
 * 2. Circuit Breaker - 实时熔断检测
 * 3. 维护当前市场状态 (存入 Redis)
 * 
 * 分析依据:
 * - 1H K线 (最近 24 根) + 4H K线 (最近 6 根)
 * - 使用 GPT-4o-mini 分析趋势
 * - 输出: BULLISH / BEARISH / SIDEWAYS / VOLATILE
 */

import * as ccxt from 'ccxt';
import { EMA, BollingerBands, ATR } from 'technicalindicators';
import { config } from '../config/index.js';
import { 
  MARKET_REGIMES, 
  CIRCUIT_BREAKER, 
  MACRO_ANALYSIS,
  type MarketRegime 
} from '../config/strategy.js';
import { REGIME_CONFIG, type RegimeMethod } from '../config/regime.js';
import { log } from '../utils/logger.js';
import type { Candle } from '../types/index.js';
import { hmmRegimeService, type HmmRegimeResponse } from './HmmRegimeService.js';
import Database from 'better-sqlite3';
import path from 'path';

// ============================================================
// Redis Key 定义
// ============================================================

const KEY_PREFIX = config.redis.keyPrefix;
const KEYS = {
  REGIME: `${KEY_PREFIX}${CIRCUIT_BREAKER.REDIS_KEY}`,
  CIRCUIT_BREAKER: `${KEY_PREFIX}${CIRCUIT_BREAKER.CIRCUIT_BREAKER_KEY}`,
  LAST_ANALYSIS: `${KEY_PREFIX}MARKET:LAST_ANALYSIS`,
};

// ============================================================
// RegimeService 实现
// ============================================================

export class RegimeService {
  private static instance: RegimeService;
  
  // ccxt 实例 (使用普通 REST API，避免 WebSocket 冲突)
  private exchange: ccxt.binance;
  
  // API Key
  private apiKey: string | null = null;
  private apiBaseUrl: string = 'https://api.deepseek.com/v1';
  private modelName: string = 'indicator-v1';
  private regimeMethod: RegimeMethod = REGIME_CONFIG.method;
  private llmAvailable = false;
  
  // 当前状态
  private currentRegime: MarketRegime = MARKET_REGIMES.SIDEWAYS;
  private isEnabled = true; // 指标法始终可用
  private analysisInterval: NodeJS.Timeout | null = null;
  private circuitBreakerExpiry = 0;
  
  // 统计
  private analysisCount = 0;
  private circuitBreakerCount = 0;
  private lastAnalysisTime = 0;
  private lastAnalysisResult: {
    regime: MarketRegime;
    confidence: number;
    reason: string;
    klines1H: number;
    klines4H: number;
  } | null = null;

  private currentSymbol = 'BTCUSDT';
  
  // HMM 行情数据
  private hmmRegime: HmmRegimeResponse | null = null;
  private useHmm = false; // v4.0: 禁用 HMM，直接使用指标法
  
  // v4.0: SQLite 行情缓存数据库
  private regimeCacheDb: Database.Database | null = null;
  private lastSavedTimestamp = 0; // 避免重复保存

  private constructor() {
    // 初始化 ccxt (普通 REST API，非 WebSocket)
    this.exchange = new ccxt.binance({
      enableRateLimit: true,
      options: {
        defaultType: 'future',
      },
    });

    // LLM 可用性检测（可选）
    const deepseekKey = process.env.DEEPSEEK_API_KEY;
    const openaiKey = process.env.OPENAI_API_KEY;
    if (deepseekKey) {
      this.apiKey = deepseekKey;
      this.apiBaseUrl = 'https://api.deepseek.com/v1';
      this.llmAvailable = true;
    } else if (openaiKey) {
      this.apiKey = openaiKey;
      this.apiBaseUrl = 'https://api.openai.com/v1';
      this.llmAvailable = true;
    }

    // 方法选择与日志
    this.modelName = this.regimeMethod === 'indicator' ? 'indicator-v1' : (this.llmAvailable ? 'llm' : 'indicator-v1');
    if (this.regimeMethod === 'llm' && !this.llmAvailable) {
      log.warn('│ REGIME_METHOD=llm 但未配置 LLM Key，自动回退到指标法');
      this.regimeMethod = 'indicator';
    }

    // v4.0: 初始化 SQLite 行情缓存数据库
    this.initRegimeCacheDb();

    log.info('┌─────────────────────────────────────────');
    log.info('│ 🌍 RegimeService Initialized');
    log.info(`│ Method: ${this.regimeMethod}`);
    log.info(`│ Model: ${this.modelName}${this.regimeMethod === 'llm' ? (this.apiBaseUrl.includes('deepseek') ? ' (DeepSeek V3)' : ' (OpenAI)') : ''}`);
    log.info(`│ Analysis Interval: ${MACRO_ANALYSIS.INTERVAL_MS / 60000} minutes`);
    log.info(`│ SQLite Cache: ${this.regimeCacheDb ? '✅ Connected' : '❌ Not available'}`);
    log.info('│ Status: ✅ Enabled');
    log.info('└─────────────────────────────────────────');
  }

  /**
   * v4.0: 初始化 SQLite 行情缓存数据库
   */
  private initRegimeCacheDb(): void {
    try {
      // Docker 内路径: /app/regime-data/regime_cache.db
      // 本地路径: apps/regime-service/data/regime_cache.db
      const possiblePaths = [
        '/app/regime-data/regime_cache.db',
        path.join(process.cwd(), 'apps/regime-service/data/regime_cache.db'),
      ];
      
      for (const dbPath of possiblePaths) {
        try {
          this.regimeCacheDb = new Database(dbPath);
          log.info(`[RegimeService] Connected to regime cache: ${dbPath}`);
          
          // 确保表存在
          this.regimeCacheDb.exec(`
            CREATE TABLE IF NOT EXISTS regime_cache (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              symbol TEXT NOT NULL,
              timestamp INTEGER NOT NULL,
              regime TEXT NOT NULL,
              confidence REAL DEFAULT 0.5,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(symbol, timestamp)
            )
          `);
          this.regimeCacheDb.exec(`
            CREATE INDEX IF NOT EXISTS idx_regime_cache_lookup 
            ON regime_cache(symbol, timestamp DESC)
          `);
          
          return;
        } catch (e) {
          // 尝试下一个路径
        }
      }
      
      log.warn('[RegimeService] Could not connect to regime cache database');
    } catch (error: any) {
      log.warn(`[RegimeService] Failed to init regime cache DB: ${error.message}`);
    }
  }

  /**
   * v4.0: 保存行情到 SQLite
   * 改为每 1 分钟保存一次（与 1m K线对齐），确保实时触发能读取到最新数据
   */
  private saveRegimeToSqlite(regime: MarketRegime, confidence = 0.7): void {
    if (!this.regimeCacheDb) return;
    
    const nowSec = Math.floor(Date.now() / 1000);
    const alignedTs = Math.floor(nowSec / 60) * 60; // 对齐到整分
    // 每 1 分钟保存一次
    if (alignedTs - this.lastSavedTimestamp < 60) return;
    
    try {
      const symbol = this.currentSymbol === 'BTCUSDT' ? 'BTC-USDT-SWAP' : 'ETH-USDT-SWAP';
      const stmt = this.regimeCacheDb.prepare(`
        INSERT OR REPLACE INTO regime_cache (symbol, timestamp, regime, confidence)
        VALUES (?, ?, ?, ?)
      `);
      stmt.run(symbol, alignedTs, regime, confidence);
      this.lastSavedTimestamp = alignedTs;
      log.debug(`[RegimeService] Saved regime to SQLite: ${regime} at ${alignedTs}`);
    } catch (error: any) {
      log.debug(`[RegimeService] Failed to save regime to SQLite: ${error.message}`);
    }
  }

  static getInstance(): RegimeService {
    if (!RegimeService.instance) {
      RegimeService.instance = new RegimeService();
    }
    return RegimeService.instance;
  }

  // ============================================================
  // 启动/停止
  // ============================================================

  /**
   * 启动宏观分析定时任务
   */
  start(symbol: string): void {
    this.currentSymbol = symbol;
    
    if (!this.isEnabled) {
      log.info('RegimeService not enabled, using default SIDEWAYS regime');
      return;
    }

    // 立即执行一次分析
    this.analyzeRegime();

    // 设置定时分析 (每 5 分钟，保持行情稳定性)
    this.analysisInterval = setInterval(() => {
      this.analyzeRegime();
    }, MACRO_ANALYSIS.INTERVAL_MS);

    log.info(`│ 🌍 RegimeService Started - Analyzing ${symbol} every ${MACRO_ANALYSIS.INTERVAL_MS / 60000} minutes`);
  }

  /**
   * 停止服务
   */
  async stop(): Promise<void> {
    if (this.analysisInterval) {
      clearInterval(this.analysisInterval);
      this.analysisInterval = null;
    }
    
    log.info('RegimeService stopped');
  }

  // ============================================================
  // 核心方法: analyzeRegime (AI 宏观定调)
  // ============================================================

  /**
   * 宏观分析 - 每 5 分钟运行
   * 
   * v4.1: 熔断不再覆盖真实行情判断，只在信号触发层面生效
   * 这样用户能看到真实的行情（如 BEARISH），而不是被熔断覆盖为 SIDEWAYS
   */
  async analyzeRegime(): Promise<MarketRegime> {
    // v4.1: 移除熔断优先逻辑，让真实行情显示给用户
    // 熔断仅在 getCurrentRegime() 中影响信号触发，不影响行情分析

    // 尝试使用 HMM 服务
    if (this.useHmm) {
      const hmmResult = await this.analyzeRegimeHMM();
      if (hmmResult !== null) {
        return hmmResult;
      }
      // HMM 不可用，回退到传统方法
      log.debug('HMM unavailable, falling back to indicator method');
    }

    if (this.regimeMethod === 'indicator') {
      return this.analyzeRegimeIndicator();
    }
    // 默认走 LLM（若不可用会被构造函数回退为指标法）
    return this.analyzeRegimeLLM();
  }

  /**
   * HMM 行情分析
   */
  private async analyzeRegimeHMM(): Promise<MarketRegime | null> {
    const startTime = Date.now();
    try {
      // 转换 symbol 格式: BTCUSDT -> BTC-USDT-SWAP
      const okxSymbol = this.toOkxSymbol(this.currentSymbol);
      
      // 获取 HMM 行情
      const hmmRegime = await hmmRegimeService.getCurrentRegime(okxSymbol);
      
      if (!hmmRegime) {
        return null;
      }

      this.hmmRegime = hmmRegime;
      
      // 转换为传统 MarketRegime
      const regime = hmmRegimeService.convertToMarketRegime(hmmRegime);
      
      this.currentRegime = regime;
      this.analysisCount++;
      this.lastAnalysisTime = Date.now();
      this.lastAnalysisResult = {
        regime,
        confidence: Math.round(hmmRegime.confidence * 100),
        reason: `HMM: ${hmmRegime.regime} (${hmmRegime.regime_cn}) | Dir: ${hmmRegime.direction}`,
        klines1H: 0,
        klines4H: 0,
      };

      const elapsed = Date.now() - startTime;
      log.info(`🧠 Regime(HMM) | ${hmmRegime.regime} (${hmmRegime.regime_cn}) | Conf: ${(hmmRegime.confidence * 100).toFixed(1)}% | Dir: ${hmmRegime.direction} | Time: ${elapsed}ms`);
      
      this.saveRegimeToRedis(regime);
      return regime;
    } catch (error: any) {
      const elapsed = Date.now() - startTime;
      log.error(`HMM regime failed (${elapsed}ms)`, { error: error?.message || error });
      return null;
    }
  }

  /**
   * 转换为 OKX 格式的交易对
   */
  private toOkxSymbol(symbol: string): string {
    // BTCUSDT -> BTC-USDT-SWAP
    const base = symbol.replace('USDT', '');
    return `${base}-USDT-SWAP`;
  }

  /**
   * 指标法判定
   */
  private async analyzeRegimeIndicator(): Promise<MarketRegime> {
    const startTime = Date.now();
    try {
      const lookback1h = Math.max(24 * REGIME_CONFIG.lookbackDaysForQuantile, 200);
      const lookback4h = Math.max(6 * REGIME_CONFIG.lookbackDaysForQuantile, 60);

      // 获取更长历史用于分位数
      const [klines1H, klines4H] = await Promise.all([
        this.fetchKlines('1h', lookback1h + 60),
        this.fetchKlines('4h', Math.ceil(lookback4h / 4) + 30),
      ]);

      if (klines1H.length < 60) {
        log.warn('Indicator regime: insufficient 1h data');
        return this.currentRegime;
      }

      // 计算特征序列
      const closes = klines1H.map(k => k.close);
      const highs = klines1H.map(k => k.high);
      const lows = klines1H.map(k => k.low);

      const m20Series = this.momentumSeries(closes, 20);
      const ema20Series = EMA.calculate({ values: closes, period: 20 });
      const ema50Series = EMA.calculate({ values: closes, period: 50 });
      const kerSeries = this.kerSeries(closes, 20);
      const atrArr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
      const rATRSeries = atrArr.map((atr, i) => atr / closes[i + (closes.length - atrArr.length)]);

      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bbwSeries = bbArr.map(bb => (bb.upper - bb.lower) / (bb.middle || 1));

      // 当前索引对齐至收盘序列末尾
      const lastIndex = closes.length - 1;
      const getAt = (series: number[], offset: number) => series[series.length - 1 - offset];

      // 分位数阈值（基于全序列）
      const q = (arr: number[], p: number) => this.quantile(arr.filter(n => Number.isFinite(n)), p);
      const thr = {
        m20_up: q(m20Series, REGIME_CONFIG.trendUpPct),
        m20_down: q(m20Series, REGIME_CONFIG.trendDownPct),
        ker_trend: q(kerSeries, REGIME_CONFIG.trendUpPct),
        ratr_high: q(rATRSeries, REGIME_CONFIG.highVolPct),
        bbw_high: q(bbwSeries, REGIME_CONFIG.highVolPct),
        m20_ext_up: q(m20Series, REGIME_CONFIG.extremeUpPct),
        m20_ext_down: q(m20Series, REGIME_CONFIG.extremeDownPct),
      } as const;

      const now = {
        m20: getAt(m20Series, 0),
        ema20: ema20Series[ema20Series.length - 1],
        ema50: ema50Series[ema50Series.length - 1],
        ker: getAt(kerSeries, 0),
        rATR: getAt(rATRSeries, 0),
        bbw: getAt(bbwSeries, 0),
      };

      let candidate: MarketRegime = MARKET_REGIMES.SIDEWAYS;
      const bullCond = now.m20 >= thr.m20_up && now.ema20 > now.ema50 && now.ker >= thr.ker_trend;
      const bearCond = now.m20 <= thr.m20_down && now.ema20 < now.ema50 && now.ker >= thr.ker_trend;
      if (bullCond) candidate = MARKET_REGIMES.BULLISH;
      else if (bearCond) candidate = MARKET_REGIMES.BEARISH;

      const volHigh = (now.rATR >= thr.ratr_high) || (now.bbw >= thr.bbw_high);

      // 4h 反向降级
      let reason = '';
      if (klines4H.length >= 40) {
        const closes4h = klines4H.map(k => k.close);
        const m20_4h_series = this.momentumSeries(closes4h, 20);
        const thrOppose = this.quantile(m20_4h_series.map(Math.abs), REGIME_CONFIG.fourHourOpposePct);
        const m20_4h_now = m20_4h_series[m20_4h_series.length - 1];
        if (candidate === MARKET_REGIMES.BULLISH && m20_4h_now < 0 && Math.abs(m20_4h_now) >= thrOppose && now.m20 < thr.m20_ext_up) {
          candidate = MARKET_REGIMES.SIDEWAYS;
          reason = '4h 动量反向，降级为震荡';
        } else if (candidate === MARKET_REGIMES.BEARISH && m20_4h_now > 0 && Math.abs(m20_4h_now) >= thrOppose && now.m20 > thr.m20_ext_down) {
          candidate = MARKET_REGIMES.SIDEWAYS;
          reason = '4h 动量反向，降级为震荡';
        }
      }

      // v4.0: 移除 VOLATILE，高波动且无方向也归为震荡
      let regime: MarketRegime = candidate;

      // 最近3根投票
      const votes = this.classifyLastNBars(3, {
        m20Series, ema20Series, ema50Series, kerSeries, rATRSeries, bbwSeries, thr
      });
      const votedRegime = votes.candidate;

      // 最短驻留：若新 regime 与当前不同，且票数不足 2，则保持当前
      if (this.currentRegime !== votedRegime && votes.votesForNew < 2) {
        regime = this.currentRegime;
        reason = reason || '投票不足，保持原状态';
      } else {
        regime = votedRegime;
      }

      // v4.0: 移除 VOLATILE，高波动也归为震荡
      // if (volHigh && regime === MARKET_REGIMES.SIDEWAYS) regime = MARKET_REGIMES.VOLATILE;

      const confidence = this.computeConfidence({ now, thr, votes, volHigh, regime });

      this.currentRegime = regime;
      this.analysisCount++;
      this.lastAnalysisTime = Date.now();
      this.lastAnalysisResult = {
        regime,
        confidence,
        reason: reason || this.buildIndicatorReason(now, volHigh, votes),
        klines1H: klines1H.length,
        klines4H: klines4H.length,
      };

      const elapsed = Date.now() - startTime;
      log.info(`🌍 Regime(ind) | Result: ${regime} | Conf: ${confidence}% | Time: ${elapsed}ms`);
      this.saveRegimeToRedis(regime);
      this.saveRegimeToSqlite(regime, confidence / 100); // v4.0: 保存到 SQLite
      return regime;
    } catch (error: any) {
      const elapsed = Date.now() - startTime;
      log.error(`Indicator regime failed (${elapsed}ms)`, { error: error?.message || error });
      return this.currentRegime;
    }
  }

  /** LLM 判定（原逻辑提取） */
  private async analyzeRegimeLLM(): Promise<MarketRegime> {
    const startTime = Date.now();
    try {
      const [klines1H, klines4H] = await Promise.all([
        this.fetchKlines('1h', MACRO_ANALYSIS.KLINES_1H_COUNT),
        this.fetchKlines('4h', MACRO_ANALYSIS.KLINES_4H_COUNT),
      ]);

      if (klines1H.length < 10 || klines4H.length < 3) {
        log.warn('Insufficient macro data for LLM regime analysis');
        return this.currentRegime;
      }

      const summary1H = this.calculateKlineSummary(klines1H);
      const summary4H = this.calculateKlineSummary(klines4H);
      const prompt = this.buildRegimePrompt(summary1H, summary4H);

      const timeoutMs = 15000; // 15 秒超时
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const response = await fetch(`${this.apiBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.modelName === 'llm' ? 'deepseek-chat' : this.modelName,
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user },
          ],
          temperature: 0.2,
          max_tokens: 300,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!response.ok) throw new Error(`API error: ${response.status} ${response.statusText}`);
      const data = await response.json() as { choices?: { message?: { content?: string } }[] };
      const content = data.choices?.[0]?.message?.content || '';
      const result = this.parseRegimeResponse(content);

      this.currentRegime = result.regime;
      this.analysisCount++;
      this.lastAnalysisTime = Date.now();
      this.lastAnalysisResult = {
        regime: result.regime,
        confidence: result.confidence,
        reason: result.reason,
        klines1H: klines1H.length,
        klines4H: klines4H.length,
      };

      const elapsed = Date.now() - startTime;
      log.info(`🌍 Regime(llm) | Result: ${result.regime} | Conf: ${result.confidence}% | Time: ${elapsed}ms`);
      this.saveRegimeToRedis(result.regime);
      this.saveRegimeToSqlite(result.regime, result.confidence / 100); // v4.0: 保存到 SQLite
      return result.regime;
    } catch (error: any) {
      const elapsed = Date.now() - startTime;
      log.error(`Failed to analyze regime via LLM (${elapsed}ms)`, { error: error?.message || error });
      return this.currentRegime;
    }
  }

  // === 指标法工具 ===
  private momentumSeries(closes: number[], period: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < closes.length; i++) {
      if (i < period) { out.push(NaN); continue; }
      const v = (closes[i] - closes[i - period]) / closes[i - period];
      out.push(v);
    }
    return out.filter((_, i) => i >= period); // 舍弃前期 NaN
  }

  private kerSeries(closes: number[], period: number): number[] {
    const out: number[] = [];
    let prev = closes[0];
    const abs = Math.abs;
    for (let i = 0; i < closes.length; i++) {
      if (i < period) { out.push(NaN); continue; }
      const change = abs(closes[i] - closes[i - period]);
      let volatility = 0;
      for (let j = i - period + 1; j <= i; j++) volatility += abs(closes[j] - closes[j - 1]);
      out.push(volatility === 0 ? 0 : change / volatility);
      prev = closes[i];
    }
    return out.filter((_, i) => i >= period);
  }

  private quantile(arr: number[], p: number): number {
    if (!arr.length) return 0;
    const sorted = [...arr].filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
    return sorted[idx];
  }

  private classifyLastNBars(n: number, ctx: {
    m20Series: number[];
    ema20Series: number[];
    ema50Series: number[];
    kerSeries: number[];
    rATRSeries: number[];
    bbwSeries: number[];
    thr: {
      m20_up: number; m20_down: number; ker_trend: number;
    } & Record<string, number>;
  }): { candidate: MarketRegime; votesForNew: number } {
    const len = Math.min(
      ctx.m20Series.length,
      ctx.ema20Series.length,
      ctx.ema50Series.length,
      ctx.kerSeries.length,
      ctx.rATRSeries.length,
      ctx.bbwSeries.length,
    );
    // v4.0: 只记录三种行情投票
    const votes: Record<string, number> = {
      [MARKET_REGIMES.BULLISH]: 0,
      [MARKET_REGIMES.BEARISH]: 0,
      [MARKET_REGIMES.SIDEWAYS]: 0,
    };
    for (let k = 0; k < n; k++) {
      const i = len - 1 - k;
      const m20 = ctx.m20Series[i];
      const ema20 = ctx.ema20Series[ctx.ema20Series.length - 1 - k];
      const ema50 = ctx.ema50Series[ctx.ema50Series.length - 1 - k];
      const ker = ctx.kerSeries[i];
      const bull = m20 >= ctx.thr.m20_up && ema20 > ema50 && ker >= ctx.thr.ker_trend;
      const bear = m20 <= ctx.thr.m20_down && ema20 < ema50 && ker >= ctx.thr.ker_trend;
      if (bull) votes[MARKET_REGIMES.BULLISH]++;
      else if (bear) votes[MARKET_REGIMES.BEARISH]++;
      else votes[MARKET_REGIMES.SIDEWAYS]++;
    }
    const candidate = Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0] as MarketRegime;
    const votesForNew = votes[candidate];
    return { candidate, votesForNew };
  }

  private computeConfidence(params: { now: any; thr: any; votes: { candidate: MarketRegime; votesForNew: number }; volHigh: boolean; regime: MarketRegime }): number {
    const { now, thr, votes, volHigh, regime } = params;
    let conf = regime === MARKET_REGIMES.SIDEWAYS ? 55 : 65;
    if (regime === MARKET_REGIMES.BULLISH) {
      conf += Math.max(0, (now.m20 - thr.m20_up)) * 100; // 动量越强越高
      conf += Math.max(0, (now.ker - thr.ker_trend)) * 50;
    } else if (regime === MARKET_REGIMES.BEARISH) {
      conf += Math.max(0, (thr.m20_down - now.m20)) * 100;
      conf += Math.max(0, (now.ker - thr.ker_trend)) * 50;
    }
    conf += (votes.votesForNew - 1) * 10; // 0..2 票
    // v4.0: 移除 VOLATILE 检查
    if (volHigh) conf -= 10;
    return Math.max(0, Math.min(100, Math.round(conf)));
  }

  private buildIndicatorReason(now: { m20: number; ker: number; rATR: number; bbw: number; ema20: number; ema50: number }, volHigh: boolean, votes: { candidate: MarketRegime; votesForNew: number }): string {
    const parts: string[] = [];
    parts.push(`M20 ${(now.m20 * 100).toFixed(2)}%`);
    parts.push(`KER ${(now.ker * 100).toFixed(1)}%`);
    parts.push(`EMA20 ${now.ema20.toFixed(2)} / EMA50 ${now.ema50.toFixed(2)}`);
    if (volHigh) parts.push('高波动');
    parts.push(`投票 ${votes.candidate}(${votes.votesForNew}/3)`);
    return parts.join(' | ');
  }

  /**
   * 获取 K 线数据
   */
  private async fetchKlines(timeframe: string, limit: number): Promise<Candle[]> {
    try {
      const ccxtSymbol = this.toCcxtSymbol(this.currentSymbol);
      const ohlcv = await this.exchange.fetchOHLCV(ccxtSymbol, timeframe, undefined, limit);
      
      return ohlcv.map((bar: ccxt.OHLCV) => ({
        time: Math.floor((bar[0] as number) / 1000),
        open: bar[1] as number,
        high: bar[2] as number,
        low: bar[3] as number,
        close: bar[4] as number,
        volume: bar[5] as number,
      }));
    } catch (error) {
      log.error(`Failed to fetch ${timeframe} klines`, { error });
      return [];
    }
  }

  /**
   * 计算 K 线摘要
   */
  private calculateKlineSummary(klines: Candle[]): {
    trend: 'up' | 'down' | 'sideways';
    priceChange: number;
    avgVolume: number;
    volatility: number;
    higherHighs: number;
    lowerLows: number;
  } {
    if (klines.length < 2) {
      return { trend: 'sideways', priceChange: 0, avgVolume: 0, volatility: 0, higherHighs: 0, lowerLows: 0 };
    }

    const firstClose = klines[0].close;
    const lastClose = klines[klines.length - 1].close;
    const priceChange = ((lastClose - firstClose) / firstClose) * 100;

    // 计算平均成交量
    const avgVolume = klines.reduce((sum, k) => sum + k.volume, 0) / klines.length;

    // 计算波动率 (ATR 简化版)
    const avgRange = klines.reduce((sum, k) => sum + ((k.high - k.low) / k.close * 100), 0) / klines.length;

    // 计算 Higher Highs 和 Lower Lows
    let higherHighs = 0;
    let lowerLows = 0;
    for (let i = 1; i < klines.length; i++) {
      if (klines[i].high > klines[i - 1].high) higherHighs++;
      if (klines[i].low < klines[i - 1].low) lowerLows++;
    }

    // 判断趋势
    let trend: 'up' | 'down' | 'sideways' = 'sideways';
    if (priceChange > 1.5 && higherHighs > lowerLows) trend = 'up';
    else if (priceChange < -1.5 && lowerLows > higherHighs) trend = 'down';

    return {
      trend,
      priceChange: Math.round(priceChange * 100) / 100,
      avgVolume: Math.round(avgVolume),
      volatility: Math.round(avgRange * 100) / 100,
      higherHighs,
      lowerLows,
    };
  }

  /**
   * 构建分析 Prompt
   */
  private buildRegimePrompt(summary1H: ReturnType<typeof this.calculateKlineSummary>, summary4H: ReturnType<typeof this.calculateKlineSummary>): { system: string; user: string } {
    const system = `You are a professional crypto market analyst specializing in trend identification.
Your task is to determine the current market regime based on multi-timeframe analysis.

MARKET REGIMES:
- BULLISH: Clear uptrend with higher highs and higher lows, positive momentum
- BEARISH: Clear downtrend with lower highs and lower lows, negative momentum  
- SIDEWAYS: No clear trend, price oscillating in a range, mixed signals

ANALYSIS RULES:
1. 4H timeframe carries more weight than 1H for regime determination
2. If 1H and 4H disagree, lean towards SIDEWAYS
3. Price change > 2% with consistent trend pattern = strong regime signal
4. High volatility without clear direction = SIDEWAYS

OUTPUT FORMAT (JSON only, no explanation):
{
  "regime": "BULLISH" | "BEARISH" | "SIDEWAYS",
  "confidence": <number 0-100>,
  "reason": "<brief 20 word explanation>"
}`;

    const user = `Analyze the current market regime for ${this.currentSymbol}:

1H TIMEFRAME (Last 24 candles):
- Trend: ${summary1H.trend}
- Price Change: ${summary1H.priceChange}%
- Avg Volatility: ${summary1H.volatility}%
- Higher Highs: ${summary1H.higherHighs}, Lower Lows: ${summary1H.lowerLows}

4H TIMEFRAME (Last 6 candles):
- Trend: ${summary4H.trend}
- Price Change: ${summary4H.priceChange}%
- Avg Volatility: ${summary4H.volatility}%
- Higher Highs: ${summary4H.higherHighs}, Lower Lows: ${summary4H.lowerLows}

Determine the market regime.`;

    return { system, user };
  }

  /**
   * 解析 LLM 响应
   */
  private parseRegimeResponse(content: string): { regime: MarketRegime; confidence: number; reason: string } {
    try {
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        const regime = this.validateRegime(parsed.regime);
        return {
          regime,
          confidence: Math.min(100, Math.max(0, parsed.confidence || 50)),
          reason: parsed.reason || 'AI analysis completed',
        };
      }
    } catch (e) {
      log.warn('Failed to parse regime response, using default');
    }

    return {
      regime: MARKET_REGIMES.SIDEWAYS,
      confidence: 50,
      reason: 'Unable to parse AI response',
    };
  }

  /**
   * 验证市场状态
   */
  private validateRegime(regime: string): MarketRegime {
    const upper = regime?.toUpperCase();
    if (upper === 'BULLISH') return MARKET_REGIMES.BULLISH;
    if (upper === 'BEARISH') return MARKET_REGIMES.BEARISH;
    // v4.0: 移除 VOLATILE，默认返回 SIDEWAYS
    return MARKET_REGIMES.SIDEWAYS;
  }

  // ============================================================
  // 核心方法: checkCircuitBreaker (熔断检测)
  // ============================================================

  /**
   * 熔断检测 - 实时检查
   * 
   * 如果当前 K 线振幅 > 1.5% (Flash Crash)，立即触发熔断
   * 熔断状态持续 15 分钟
   */
  checkCircuitBreaker(candle: Candle): boolean {
    if (!candle) return false;

    // 计算振幅: (high - low) / open * 100
    const amplitude = ((candle.high - candle.low) / candle.open) * 100;

    if (amplitude > CIRCUIT_BREAKER.AMPLITUDE_THRESHOLD) {
      // 触发熔断！
      this.triggerCircuitBreaker(amplitude);
      return true;
    }

    return false;
  }

  /**
   * 触发熔断
   * v4.1: 熔断不再覆盖真实行情，只记录熔断状态
   */
  private triggerCircuitBreaker(amplitude: number): void {
    this.circuitBreakerExpiry = Date.now() + CIRCUIT_BREAKER.DURATION_MS;
    // v4.1: 不再覆盖 currentRegime，让用户看到真实行情
    // this.currentRegime = MARKET_REGIMES.SIDEWAYS;
    this.circuitBreakerCount++;

    log.warn(
      `🚨 CIRCUIT BREAKER TRIGGERED! | ` +
      `Amplitude: ${amplitude.toFixed(2)}% > ${CIRCUIT_BREAKER.AMPLITUDE_THRESHOLD}% | ` +
      `Duration: ${CIRCUIT_BREAKER.DURATION_MS / 60000} minutes | ` +
      `Expires: ${new Date(this.circuitBreakerExpiry).toLocaleTimeString()} | ` +
      `Real Regime: ${this.currentRegime}`
    );

    // v4.1: 不再保存 SIDEWAYS 到 Redis，保持真实行情
    // this.saveRegimeToRedis(MARKET_REGIMES.SIDEWAYS);
  }

  /**
   * 检查熔断是否过期
   */
  isCircuitBreakerActive(): boolean {
    return Date.now() < this.circuitBreakerExpiry;
  }

  // ============================================================
  // Redis 操作
  // ============================================================

  /**
   * 保存市场状态到 Redis
   */
  private async saveRegimeToRedis(regime: MarketRegime): Promise<void> {
    try {
      // 延迟导入以避免循环依赖
      const { redisService } = await import('./RedisService.js');
      if (!redisService.getConnectionStatus()) return;

      const client = (redisService as any).client;
      await client.setEx(KEYS.REGIME, MACRO_ANALYSIS.REDIS_TTL, regime);
    } catch (error) {
      // 忽略 Redis 错误
    }
  }

  /**
   * 从 Redis 加载市场状态
   */
  async loadRegimeFromRedis(): Promise<MarketRegime> {
    try {
      const { redisService } = await import('./RedisService.js');
      if (!redisService.getConnectionStatus()) return this.currentRegime;

      const client = (redisService as any).client;
      const regime = await client.get(KEYS.REGIME);
      if (regime) {
        this.currentRegime = this.validateRegime(regime);
      }
    } catch (error) {
      // 忽略
    }
    return this.currentRegime;
  }

  // ============================================================
  // 数据访问
  // ============================================================

  /**
   * 获取当前市场状态
   * v4.1: 始终返回真实行情，熔断状态通过 isCircuitBreakerActive() 单独查询
   */
  getCurrentRegime(): MarketRegime {
    // v4.1: 始终返回真实行情，熔断不再覆盖
    return this.currentRegime;
  }

  /**
   * 设置当前市场状态 (用于测试或手动覆盖)
   */
  setCurrentRegime(regime: MarketRegime): void {
    this.currentRegime = regime;
  }

  /**
   * 获取服务状态
   */
  getStats(): {
    enabled: boolean;
    currentRegime: MarketRegime;
    analysisCount: number;
    circuitBreakerCount: number;
    circuitBreakerActive: boolean;
    circuitBreakerExpiry: number | null;
    lastAnalysis: {
      regime: MarketRegime;
      confidence: number;
      reason: string;
      klines1H: number;
      klines4H: number;
    } | null;
    model: string;
  } {
    return {
      enabled: this.isEnabled,
      currentRegime: this.getCurrentRegime(),
      analysisCount: this.analysisCount,
      circuitBreakerCount: this.circuitBreakerCount,
      circuitBreakerActive: this.isCircuitBreakerActive(),
      circuitBreakerExpiry: this.isCircuitBreakerActive() ? this.circuitBreakerExpiry : null,
      lastAnalysis: this.lastAnalysisResult,
      model: this.modelName,
    };
  }

  /**
   * 服务是否启用
   */
  isServiceEnabled(): boolean {
    return this.isEnabled;
  }

  // ============================================================
  // 工具方法
  // ============================================================

  /**
   * 转换为 ccxt 格式的交易对
   */
  private toCcxtSymbol(symbol: string): string {
    const base = symbol.replace('USDT', '');
    return `${base}/USDT:USDT`;
  }
}

// 导出单例
export const regimeService = RegimeService.getInstance();
