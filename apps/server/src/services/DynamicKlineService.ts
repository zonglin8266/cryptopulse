/**
 * DynamicKlineService - 动态 K 线获取服务
 * 
 * 功能:
 * - 从 OKX REST API 实时拉取任意币种的 K 线数据
 * - 计算技术指标 (RSI, BB, ATR, EMA)
 * - 内置缓存机制，避免频繁请求 API
 * - 支持所有 USDT 永续合约
 */

import { RestClient } from 'okx-api';
import { RSI, BollingerBands, ATR, EMA, MACD } from 'technicalindicators';
import { log } from '../utils/logger.js';

// ============================================================
// 类型定义
// ============================================================
export interface DynamicCandle {
  time: number;      // 毫秒时间戳
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface DynamicIndicators {
  symbol: string;
  timestamp: number;
  price: number;
  
  // RSI
  rsi: number;
  rsiOversold: boolean;   // RSI < 30
  rsiOverbought: boolean; // RSI > 70
  
  // 布林带
  bbUpper: number;
  bbMiddle: number;
  bbLower: number;
  bbPosition: 'above_upper' | 'below_lower' | 'middle';
  bbWidth: number;        // 布林带宽度 (%)
  
  // ATR
  atr: number;
  atrPercent: number;     // ATR 占价格的百分比
  
  // EMA
  ema20: number;
  ema50: number;
  priceVsEma20: number;   // 价格相对 EMA20 偏离 (%)
  trend: 'up' | 'down' | 'sideways';
  
  // 动量
  mom5: number;           // 5 根 K 线动量 (%)
  mom10: number;          // 10 根 K 线动量 (%)
  
  // MACD
  macdHist: number;
  macdHistUp: boolean;
  
  // 原始数据
  candles: DynamicCandle[];
}

interface CacheEntry {
  indicators: DynamicIndicators;
  expireAt: number;
}

// ============================================================
// 配置
// ============================================================
const CONFIG = {
  CACHE_TTL: 3 * 60 * 1000,     // 缓存有效期: 3 分钟
  KLINE_COUNT: 100,              // 获取 K 线数量
  TIMEFRAME: '1m',               // 时间周期
  MIN_VOLUME_24H: 10_000_000,    // 最小 24h 成交量 (美元)
  REQUEST_TIMEOUT: 5000,         // API 请求超时
  MAX_CONCURRENT: 5,             // 最大并发请求
};

// ============================================================
// DynamicKlineService
// ============================================================
class DynamicKlineService {
  private rest: RestClient;
  private cache: Map<string, CacheEntry> = new Map();
  private pendingRequests: Map<string, Promise<DynamicIndicators | null>> = new Map();
  private requestCount = 0;
  
  constructor() {
    this.rest = new RestClient();
    log.info('[DynamicKlineService] Initialized');
    
    // 定期清理过期缓存
    setInterval(() => this.cleanCache(), 60 * 1000);
  }
  
  /**
   * 获取币种的技术指标
   * 自带缓存，相同币种短时间内不会重复请求
   */
  async getIndicators(symbol: string): Promise<DynamicIndicators | null> {
    // 1. 检查缓存
    const cached = this.cache.get(symbol);
    if (cached && cached.expireAt > Date.now()) {
      return cached.indicators;
    }
    
    // 2. 检查是否正在请求中 (防止重复请求)
    const pending = this.pendingRequests.get(symbol);
    if (pending) {
      return pending;
    }
    
    // 3. 发起新请求
    const promise = this.fetchAndCalculate(symbol);
    this.pendingRequests.set(symbol, promise);
    
    try {
      const result = await promise;
      return result;
    } finally {
      this.pendingRequests.delete(symbol);
    }
  }
  
  /**
   * 批量获取多个币种的指标
   */
  async getMultipleIndicators(symbols: string[]): Promise<Map<string, DynamicIndicators>> {
    const results = new Map<string, DynamicIndicators>();
    
    // 分批处理，避免并发过多
    const batches: string[][] = [];
    for (let i = 0; i < symbols.length; i += CONFIG.MAX_CONCURRENT) {
      batches.push(symbols.slice(i, i + CONFIG.MAX_CONCURRENT));
    }
    
    for (const batch of batches) {
      const promises = batch.map(async (symbol) => {
        const indicators = await this.getIndicators(symbol);
        if (indicators) {
          results.set(symbol, indicators);
        }
      });
      await Promise.all(promises);
    }
    
    return results;
  }
  
  /**
   * 从 OKX 获取 K 线并计算指标
   */
  private async fetchAndCalculate(symbol: string): Promise<DynamicIndicators | null> {
    try {
      this.requestCount++;
      
      // 获取 K 线数据
      const candles = await this.fetchKlines(symbol);
      if (!candles || candles.length < 50) {
        log.warn(`[DynamicKlineService] Not enough candles for ${symbol}: ${candles?.length || 0}`);
        return null;
      }
      
      // 计算指标
      const indicators = this.calculateIndicators(symbol, candles);
      
      // 写入缓存
      this.cache.set(symbol, {
        indicators,
        expireAt: Date.now() + CONFIG.CACHE_TTL,
      });
      
      return indicators;
    } catch (error: unknown) {
      log.error(`[DynamicKlineService] Failed to fetch ${symbol}:`, String(error));
      return null;
    }
  }
  
  /**
   * 从 OKX REST API 获取 K 线
   */
  private async fetchKlines(symbol: string): Promise<DynamicCandle[]> {
    try {
      // OKX API: 获取历史 K 线
      // https://www.okx.com/docs-v5/en/#rest-api-market-data-get-candlesticks
      const response = await this.rest.getCandles({
        instId: symbol,
        bar: CONFIG.TIMEFRAME,
        limit: String(CONFIG.KLINE_COUNT),
      });
      
      if (!response || !Array.isArray(response)) {
        return [];
      }
      
      // OKX 返回格式: [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]
      // 按时间正序排列 (OKX 返回倒序)
      const candles: DynamicCandle[] = response
        .map((item: any) => ({
          time: parseInt(item[0]),
          open: parseFloat(item[1]),
          high: parseFloat(item[2]),
          low: parseFloat(item[3]),
          close: parseFloat(item[4]),
          volume: parseFloat(item[5]),
        }))
        .reverse();
      
      return candles;
    } catch (error: unknown) {
      log.error(`[DynamicKlineService] API error for ${symbol}:`, String(error));
      return [];
    }
  }
  
  /**
   * 计算技术指标
   */
  private calculateIndicators(symbol: string, candles: DynamicCandle[]): DynamicIndicators {
    const closes = candles.map(c => c.close);
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const currentPrice = closes[closes.length - 1];
    
    // RSI (14)
    const rsiValues = RSI.calculate({ values: closes, period: 14 });
    const rsi = rsiValues[rsiValues.length - 1] || 50;
    
    // 布林带 (20, 2)
    const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
    const bb = bbValues[bbValues.length - 1] || { upper: currentPrice, middle: currentPrice, lower: currentPrice };
    
    let bbPosition: 'above_upper' | 'below_lower' | 'middle' = 'middle';
    if (currentPrice > bb.upper) bbPosition = 'above_upper';
    else if (currentPrice < bb.lower) bbPosition = 'below_lower';
    
    const bbWidth = bb.middle > 0 ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;
    
    // ATR (14)
    const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
    const atr = atrValues[atrValues.length - 1] || currentPrice * 0.01;
    const atrPercent = (atr / currentPrice) * 100;
    
    // EMA (20, 50)
    const ema20Values = EMA.calculate({ values: closes, period: 20 });
    const ema50Values = EMA.calculate({ values: closes, period: 50 });
    const ema20 = ema20Values[ema20Values.length - 1] || currentPrice;
    const ema50 = ema50Values[ema50Values.length - 1] || currentPrice;
    const priceVsEma20 = ((currentPrice - ema20) / ema20) * 100;
    
    // 趋势判断
    let trend: 'up' | 'down' | 'sideways' = 'sideways';
    if (ema20 > ema50 * 1.002) trend = 'up';
    else if (ema20 < ema50 * 0.998) trend = 'down';
    
    // 动量
    const mom5 = closes.length >= 5 
      ? ((currentPrice - closes[closes.length - 5]) / closes[closes.length - 5]) * 100 
      : 0;
    const mom10 = closes.length >= 10 
      ? ((currentPrice - closes[closes.length - 10]) / closes[closes.length - 10]) * 100 
      : 0;
    
    // MACD
    const macdValues = MACD.calculate({
      values: closes,
      fastPeriod: 12,
      slowPeriod: 26,
      signalPeriod: 9,
      SimpleMAOscillator: false,
      SimpleMASignal: false,
    });
    const macd = macdValues[macdValues.length - 1];
    const macdPrev = macdValues[macdValues.length - 2];
    const macdHist = macd?.histogram || 0;
    const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;
    
    return {
      symbol,
      timestamp: Date.now(),
      price: currentPrice,
      
      rsi,
      rsiOversold: rsi < 30,
      rsiOverbought: rsi > 70,
      
      bbUpper: bb.upper,
      bbMiddle: bb.middle,
      bbLower: bb.lower,
      bbPosition,
      bbWidth,
      
      atr,
      atrPercent,
      
      ema20,
      ema50,
      priceVsEma20,
      trend,
      
      mom5,
      mom10,
      
      macdHist,
      macdHistUp,
      
      candles,
    };
  }
  
  /**
   * 清理过期缓存
   */
  private cleanCache(): void {
    const now = Date.now();
    let cleaned = 0;
    
    for (const [symbol, entry] of this.cache.entries()) {
      if (entry.expireAt < now) {
        this.cache.delete(symbol);
        cleaned++;
      }
    }
    
    if (cleaned > 0) {
      log.debug(`[DynamicKlineService] Cleaned ${cleaned} expired cache entries`);
    }
  }
  
  /**
   * 强制刷新缓存
   */
  invalidateCache(symbol?: string): void {
    if (symbol) {
      this.cache.delete(symbol);
    } else {
      this.cache.clear();
    }
  }
  
  /**
   * 获取缓存状态
   */
  getCacheStats(): { size: number; requestCount: number } {
    return {
      size: this.cache.size,
      requestCount: this.requestCount,
    };
  }
}

// 导出单例
export const dynamicKlineService = new DynamicKlineService();
