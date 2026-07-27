/**
 * MarketService - 多时间帧市场数据引擎 (单例模式)
 * 
 * Task 4: Multi-Timeframe Refactoring
 * 
 * 职责:
 * 1. 通过 ccxt 并行加载 5m 和 15m 历史 K 线数据
 * 2. 通过 tiagosiebler/binance WebsocketClient 接收实时数据 (自动心跳 + 自动重连)
 * 3. 实时计算双周期 CVD (5m 和 15m 独立累加器)
 * 4. 管理多周期 priceBuffers 和 cvdBuffers (使用 Map<Timeframe, Denque>)
 */

import * as ccxt from 'ccxt';
import { WebsocketClient } from 'okx-api';
import Denque from 'denque';
import { SUPPORTED_TIMEFRAMES, OKX_TIMEFRAMES, TIMEFRAME_MS, OKX_INST_ID_MAP, type Timeframe } from '../config/index.js';
import { log } from '../utils/logger.js';
import { RedisService } from './RedisService.js';
import { klineStorage } from './KlineStorageService.js';
import { klineSqliteService } from './KlineSqliteService.js';
import { tickStorage } from './TickStorageService.js';
import type { Candle, AggTrade, KlineEvent, CVDBar, OKXTrade, OKXCandle, OKXWSMessage } from '../types/index.js';

// Redis 服务实例
const redisService = RedisService.getInstance();

// 缓冲区最大长度
// 重要: NEAR_LOW/NEAR_HIGH 因子需要 1440 根 K 线计算 24 小时高低点
// 设置为 1500 给予充足余量
const BUFFER_MAX_LENGTH = 1500;
const SHADOW_FLOW_MAX_MINUTES = 10;
const SHADOW_FLOW_MAX_IDS_PER_MINUTE = 20_000;
const SHADOW_FLOW_VOLUME_TOLERANCE = 1e-9;
const SHADOW_TRADE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

// CVD 状态接口
interface CVDState {
  periodTimestamp: number;  // 当前周期的时间戳 (秒)
  currentPeriodCVD: number; // 当前周期累计的 CVD
  cumulativeCVD: number;    // 全局累计 CVD
}

interface ShadowMinuteFlow {
  buy: number;
  total: number;
  count: number;
  tradeIds: Set<string>;
  overflowed: boolean;
}

export class MarketService {
  // === ccxt 实例 (使用 OKX REST API) ===
  private exchange: ccxt.okx;

  // === WebSocket (okx-api - 自动心跳 + 自动重连) ===
  private wsClient: WebsocketClient | null = null;
  private isConnected = false;

  // === 多时间帧数据缓冲区 ===
  private priceBuffers: Map<Timeframe, Denque<Candle>> = new Map();
  private finalizedPriceBuffers: Map<Timeframe, Denque<Candle>> = new Map();
  private pendingConfirmedM1 = new Map<number, Candle>();

  // Shadow flow is deduplicated by exchange trade ID and frozen only at a later barrier.
  private flowByMinute: Map<number, ShadowMinuteFlow> = new Map();
  private cvdBuffers: Map<Timeframe, Denque<CVDBar>> = new Map();
  private currentKlines: Map<Timeframe, Candle> = new Map();

  // === 双周期 CVD 状态 ===
  private cvdStates: Map<Timeframe, CVDState> = new Map();
  private tradeCount = 0;
  private messageCount = 0;

  // === 当前订阅状态 ===
  private currentSymbol = '';

  // 构造函数 - 现在是 public，支持多实例
  constructor(symbol?: string) {
    // 初始化 ccxt OKX (使用普通 REST API，无需 API Key)
    this.exchange = new ccxt.okx({
      enableRateLimit: true,
      options: {
        defaultType: 'swap', // 使用永续合约市场
      },
    });

    // 初始化所有时间帧的缓冲区
    for (const tf of SUPPORTED_TIMEFRAMES) {
      this.priceBuffers.set(tf, new Denque<Candle>());
      this.finalizedPriceBuffers.set(tf, new Denque<Candle>());
      this.cvdBuffers.set(tf, new Denque<CVDBar>());
      this.cvdStates.set(tf, {
        periodTimestamp: 0,
        currentPeriodCVD: 0,
        cumulativeCVD: 0,
      });
    }

    if (symbol) {
      this.currentSymbol = symbol;
    }

    log.info('═══════════════════════════════════════════');
    log.info(`  MarketService Initialized [${symbol || 'default'}]`);
    log.info(`  Timeframes: ${SUPPORTED_TIMEFRAMES.join(', ')}`);
    log.info(`  Buffer Max Length: ${BUFFER_MAX_LENGTH}`);
    log.info('═══════════════════════════════════════════');
  }

  // ============================================================
  // 历史数据加载 (并行加载多时间帧)
  // ============================================================

  // 后台加载状态
  private backgroundLoadingStatus: Map<Timeframe, 'idle' | 'loading' | 'done'> = new Map();
  
  /**
   * 加载历史数据 - 只加载 1m，其他周期从 1m 聚合
   * 
   * 加载策略:
   * 1. 优先从 SQLite 加载 1m 缓存
   * 2. 补充最新 1000 条
   * 3. 从 1m 聚合生成 5m/10m/15m/30m
   * 4. 后台继续加载 6 个月的 1m 历史数据
   */
  async loadAllHistoricalData(symbol: string): Promise<void> {
    log.info('┌─────────────────────────────────────────');
    log.info('│ Loading Historical Data (只加载 1m, 其他聚合)');
    log.info(`│ Symbol: ${symbol}`);
    log.info('│ Storage: 1m → SQLite (6个月), Tick → SQLite (3天)');
    log.info('└─────────────────────────────────────────');

    // 初始化存储服务
    await klineSqliteService.init();
    await tickStorage.init();
    
    // 初始化后台加载状态
    for (const tf of SUPPORTED_TIMEFRAMES) {
      this.backgroundLoadingStatus.set(tf, 'idle');
    }

    const startTime = Date.now();
    const ccxtSymbol = this.toCcxtSymbol(symbol);

    // ========== Step 1: 从 SQLite 加载 1m K线 ==========
    let m1Klines: Candle[] = [];
    
    // 从 SQLite 加载
    const cachedM1 = klineSqliteService.getKlines(symbol);
    if (cachedM1.length > 0) {
      m1Klines = cachedM1;
      log.info(`│ ✅ 1m: Loaded ${m1Klines.length} bars from SQLite`);
    } else {
      // 如果 SQLite 没数据，尝试从旧 JSON 文件迁移
      await klineStorage.init();
      const jsonM1 = await klineStorage.loadKlines(symbol, '1m');
      if (jsonM1 && jsonM1.length > 0) {
        log.info(`│ 📦 Migrating ${jsonM1.length} bars from JSON to SQLite...`);
        klineSqliteService.addKlines(symbol, jsonM1);
        m1Klines = jsonM1;
        log.info(`│ ✅ 1m: Migrated ${m1Klines.length} bars to SQLite`);
      }
    }
    
    // 智能补齐: 检查最新数据时间，补充缺失的 K 线
    try {
      const newestInDb = m1Klines.length > 0 ? m1Klines[m1Klines.length - 1].time : 0;
      const nowSec = Math.floor(Date.now() / 1000);
      const gapMinutes = Math.floor((nowSec - newestInDb) / 60);
      
      if (gapMinutes > 1) {
        log.info(`│ 🔄 检测到数据缺口: ${gapMinutes} 分钟，开始补齐...`);
        
        // 补充缺失的数据 (从最新数据时间开始)
        const gapKlines = await this.fillGap(ccxtSymbol, newestInDb, gapMinutes);
        
        if (gapKlines.length > 0) {
          m1Klines = [...m1Klines, ...gapKlines];
          m1Klines = this.deduplicateAndSort(m1Klines);
          klineSqliteService.addKlines(symbol, gapKlines);
          log.info(`│ ✅ 补齐完成: 新增 ${gapKlines.length} 条 K 线`);
        }
      } else {
        // 没有缺口，只加载最新 100 条确保数据最新
        const latestM1 = await this.exchange.fetchOHLCV(ccxtSymbol, '1m', undefined, 100);
        const latestCandles = latestM1.map((bar: ccxt.OHLCV) => ({
          time: Math.floor((bar[0] as number) / 1000),
          open: bar[1] as number,
          high: bar[2] as number,
          low: bar[3] as number,
          close: bar[4] as number,
          volume: bar[5] as number,
        }));
        
        m1Klines = [...m1Klines, ...latestCandles];
        m1Klines = this.deduplicateAndSort(m1Klines);
        klineSqliteService.addKlines(symbol, latestCandles);
      }
      
      log.info(`│ ✅ 1m: Total ${m1Klines.length} bars`);
    } catch (apiError) {
      log.warn('│ ⚠️ 1m: API failed, using cache only', { error: apiError });
    }
    
    // 存入 1m buffer - 只保留最近 BUFFER_MAX_LENGTH 条
    const m1Buffer = this.priceBuffers.get('1m')!;
    m1Buffer.clear();
    // 只加载最近的数据到内存，旧数据保留在 SQLite
    const recentM1 = m1Klines.slice(-BUFFER_MAX_LENGTH);
    recentM1.forEach(c => m1Buffer.push(c));
    log.info(`│ 💾 1m buffer: ${recentM1.length} bars (全量 ${m1Klines.length} 条存 SQLite)`);
    
    if (m1Klines.length === 0) {
      throw new Error('No 1m data available');
    }

    // ========== Step 2: 从 1m 聚合生成其他周期 ==========
    this.aggregateAllTimeframesFromM1();
    
    const elapsed = Date.now() - startTime;

    log.info('┌─────────────────────────────────────────');
    log.info('│ ✅ All Historical Data Loaded!');
    for (const tf of SUPPORTED_TIMEFRAMES) {
      const buffer = this.priceBuffers.get(tf)!;
      const lastCandle = buffer.peekBack();
      const firstCandle = buffer.peekFront();
      if (lastCandle && firstCandle) {
        const days = Math.round((lastCandle.time - firstCandle.time) / 86400);
        log.info(`│ ${tf}: ${buffer.length} bars (~${days} days)`);
      }
    }
    log.info(`│ Load Time: ${elapsed}ms`);
    log.info('└─────────────────────────────────────────');
    
    // ========== Phase 2: 后台加载更多 1m 历史 (6个月) ==========
    this.startBackgroundLoading(symbol, ccxtSymbol);
  }
  
  /**
   * 后台加载历史数据 - 加载 6 个月 1m 数据 (异步，不阻塞主流程)
   */
  private async startBackgroundLoading(symbol: string, ccxtSymbol: string): Promise<void> {
    // 检查是否需要加载更多数据
    const needsData = klineSqliteService.needsHistoricalData(symbol);
    if (!needsData.needed) {
      log.info('┌─────────────────────────────────────────');
      log.info(`│ ✅ ${symbol}: 已有 6 个月数据，无需后台加载`);
      log.info('└─────────────────────────────────────────');
      return;
    }
    
    log.info('┌─────────────────────────────────────────');
    log.info(`│ 🔄 Background: Loading ${needsData.missingBars.toLocaleString()} more 1m bars...`);
    log.info('└─────────────────────────────────────────');
    
    try {
      this.backgroundLoadingStatus.set('1m', 'loading');
      
      // 分页加载历史数据
      const newKlines = await this.fetchHistoricalKlinesPaginated(
        ccxtSymbol,
        '1m',
        needsData.missingBars,
        needsData.startTime ? needsData.startTime * 1000 : undefined
      );
      
      if (newKlines.length > 0) {
        // 写入 SQLite
        const inserted = klineSqliteService.addKlines(symbol, newKlines);
        log.info(`│ 💾 Inserted ${inserted.toLocaleString()} bars to SQLite`);
        
        // 更新内存 buffer（只保留最近 BUFFER_MAX_LENGTH 条）
        const m1Buffer = this.priceBuffers.get('1m')!;
        const existingKlines = m1Buffer.toArray();
        let allKlines = [...newKlines, ...existingKlines];
        allKlines = this.deduplicateAndSort(allKlines);
        const recent = allKlines.slice(-BUFFER_MAX_LENGTH);
        
        m1Buffer.clear();
        recent.forEach(c => m1Buffer.push(c));
        
        // 重新聚合所有周期（基于内存中的最近数据）
        this.aggregateAllTimeframesFromM1();
      }
      
      this.backgroundLoadingStatus.set('1m', 'done');
      
    } catch (error) {
      log.error('后台加载 1m 失败', { error });
      this.backgroundLoadingStatus.set('1m', 'idle');
    }
    
    log.info('┌─────────────────────────────────────────');
    log.info('│ ✅ Background Loading Complete!');
    for (const tf of SUPPORTED_TIMEFRAMES) {
      const buffer = this.priceBuffers.get(tf)!;
      const firstCandle = buffer.peekFront();
      const lastCandle = buffer.peekBack();
      if (firstCandle && lastCandle) {
        const days = Math.round((lastCandle.time - firstCandle.time) / 86400);
        log.info(`│ ${tf}: ${buffer.length} bars (~${days} days)`);
      }
    }
    log.info('└─────────────────────────────────────────');
  }
  
  /**
   * 加载单个时间周期的历史数据 (后台加载用)
   */
  private async loadHistoricalForTimeframe(
    symbol: string,
    ccxtSymbol: string,
    tf: Timeframe
  ): Promise<void> {
    const targetBars = klineStorage.getTargetBars(tf);
    const buffer = this.priceBuffers.get(tf)!;
    const existingCount = buffer.length;
    
    if (existingCount >= targetBars) {
      log.info(`│ ${tf}: 已有 ${existingCount} 条，跳过`);
      return;
    }
    
    const missingBars = targetBars - existingCount;
    log.info(`│ ${tf}: 后台加载 ${missingBars} 条历史数据...`);
    
    // 获取现有数据的最早时间
    const existingKlines = buffer.toArray();
    let endTime: number | undefined;
    if (existingKlines.length > 0) {
      endTime = existingKlines[0].time * 1000;
    }
    
    // 分页加载历史数据
    const newKlines = await this.fetchHistoricalKlinesPaginated(
      ccxtSymbol,
      tf,
      missingBars,
      endTime
    );
    
    if (newKlines.length === 0) {
      log.info(`│ ${tf}: 无更多历史数据`);
      return;
    }
    
    // 合并数据
    let allKlines = [...newKlines, ...existingKlines];
    allKlines = this.deduplicateAndSort(allKlines);
    
    // 更新 buffer（只保留最近 BUFFER_MAX_LENGTH 条）
    const recent = allKlines.slice(-BUFFER_MAX_LENGTH);
    buffer.clear();
    recent.forEach(c => buffer.push(c));
    
    // 保存到文件
    await klineStorage.saveKlines(symbol, tf, allKlines);
    
    log.info(`│ ✅ ${tf}: 后台加载完成，共 ${allKlines.length} 条`);
  }
  
  /**
   * 获取后台加载状态
   */
  getBackgroundLoadingStatus(): Record<Timeframe, string> {
    const status: Record<string, string> = {};
    for (const tf of SUPPORTED_TIMEFRAMES) {
      status[tf] = this.backgroundLoadingStatus.get(tf) || 'idle';
    }
    return status as Record<Timeframe, string>;
  }
  
  /**
   * 分页加载历史 K 线数据 (OKX 单次最多 100 条)
   */
  private async fetchHistoricalKlinesPaginated(
    ccxtSymbol: string,
    tf: Timeframe,
    targetBars: number,
    endTime?: number
  ): Promise<Candle[]> {
    const allCandles: Candle[] = [];
    const maxLimit = 100; // OKX API 限制
    let remaining = targetBars;
    let currentEndTime = endTime;
    
    while (remaining > 0) {
      const limit = Math.min(remaining, maxLimit);
      
      try {
        // Binance fetchOHLCV 支持 since 和 limit 参数
        // 我们需要用 params.endTime 来往前加载
        const params: any = {};
        if (currentEndTime) {
          params.endTime = currentEndTime - 1; // 不包含 endTime 这根 K 线
        }
        
        const ohlcv = await this.exchange.fetchOHLCV(
          ccxtSymbol,
          tf,
          undefined,
          limit,
          params
        );

        if (ohlcv.length === 0) {
          log.info(`│ ${tf}: 已达到历史数据边界`);
          break;
        }

        const candles: Candle[] = ohlcv.map((bar: ccxt.OHLCV) => ({
          time: Math.floor((bar[0] as number) / 1000),
          open: bar[1] as number,
          high: bar[2] as number,
          low: bar[3] as number,
          close: bar[4] as number,
          volume: bar[5] as number,
        }));

        // 插入到开头 (因为是往前加载)
        allCandles.unshift(...candles);
        
        // 更新下次请求的 endTime
        currentEndTime = candles[0].time * 1000;
        remaining -= candles.length;
        
        log.debug(`│ ${tf}: 已加载 ${allCandles.length}/${targetBars}...`);
        
        // 防止请求过快
        await this.sleep(100);
      } catch (error: any) {
        log.error(`分页加载失败: ${tf}`, { error: error.message });
        break;
      }
    }
    
    return allCandles;
  }
  
  /**
   * 加载最新的 K 线数据 (从缓存最后时间到现在)
   */
  private async fetchLatestKlines(
    ccxtSymbol: string,
    tf: Timeframe,
    existingKlines: Candle[]
  ): Promise<Candle[]> {
    if (existingKlines.length === 0) {
      return [];
    }
    
    const lastTime = existingKlines[existingKlines.length - 1].time * 1000;
    const now = Date.now();
    
    // 如果最后数据已经是最新的，不需要补充
    const tfMs = TIMEFRAME_MS[tf];
    if (now - lastTime < tfMs * 2) {
      return [];
    }
    
    try {
      const ohlcv = await this.exchange.fetchOHLCV(
        ccxtSymbol,
        tf,
        lastTime + 1, // 从下一根 K 线开始
        1000
      );
      
      return ohlcv.map((bar: ccxt.OHLCV) => ({
        time: Math.floor((bar[0] as number) / 1000),
        open: bar[1] as number,
        high: bar[2] as number,
        low: bar[3] as number,
        close: bar[4] as number,
        volume: bar[5] as number,
      }));
    } catch (error) {
      log.warn(`加载最新数据失败: ${tf}`);
      return [];
    }
  }
  
  /**
   * 补齐数据缺口
   * @param ccxtSymbol ccxt 格式的交易对
   * @param lastTime 最后一条数据的时间戳 (秒)
   * @param gapMinutes 缺口分钟数
   */
  private async fillGap(ccxtSymbol: string, lastTime: number, gapMinutes: number): Promise<Candle[]> {
    const allCandles: Candle[] = [];
    const maxLimit = 100; // OKX API 限制
    
    // 从 lastTime + 1分钟 开始加载
    let since = (lastTime + 60) * 1000; // 转换为毫秒
    let remaining = gapMinutes;
    let totalFetched = 0;
    
    while (remaining > 0) {
      const limit = Math.min(remaining, maxLimit);
      
      try {
        const ohlcv = await this.exchange.fetchOHLCV(
          ccxtSymbol,
          '1m',
          since,
          limit
        );
        
        if (ohlcv.length === 0) {
          log.info(`│ 📊 已获取所有可用数据`);
          break;
        }
        
        const candles: Candle[] = ohlcv.map((bar: ccxt.OHLCV) => ({
          time: Math.floor((bar[0] as number) / 1000),
          open: bar[1] as number,
          high: bar[2] as number,
          low: bar[3] as number,
          close: bar[4] as number,
          volume: bar[5] as number,
        }));
        
        allCandles.push(...candles);
        totalFetched += candles.length;
        
        // 更新下次请求的起始时间
        const lastCandle = candles[candles.length - 1];
        since = (lastCandle.time + 60) * 1000; // 下一分钟
        remaining -= candles.length;
        
        // 进度日志 (每 500 条输出一次)
        if (totalFetched % 500 === 0 || remaining <= 0) {
          log.info(`│ 📊 补齐进度: ${totalFetched}/${gapMinutes} (${Math.round(totalFetched/gapMinutes*100)}%)`);
        }
        
        // 防止请求过快
        await this.sleep(100);
      } catch (error: any) {
        log.error(`补齐数据失败`, { error: error.message });
        break;
      }
    }
    
    return allCandles;
  }

  /**
   * 从 API 补缺数据缺口 (公开方法，供 API 调用)
   * @param ccxtSymbol ccxt 格式的交易对
   * @param lastTime 最后一条数据的时间戳 (秒)
   * @param gapMinutes 缺口分钟数
   */
  async fillGapFromApi(ccxtSymbol: string, lastTime: number, gapMinutes: number): Promise<Candle[]> {
    return this.fillGap(ccxtSymbol, lastTime, gapMinutes);
  }

  /**
   * 去重并按时间排序
   */
  private deduplicateAndSort(klines: Candle[]): Candle[] {
    const map = new Map<number, Candle>();
    for (const k of klines) {
      map.set(k.time, k);
    }
    return Array.from(map.values()).sort((a, b) => a.time - b.time);
  }
  
  /**
   * 延迟函数
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * 从 1m K线聚合生成所有其他周期 (5m/10m/15m/30m)
   */
  private aggregateAllTimeframesFromM1(): void {
    const m1Buffer = this.priceBuffers.get('1m')!;
    const m1Candles = m1Buffer.toArray();
    
    if (m1Candles.length < 5) {
      log.warn('│ ⚠️ Not enough 1m data to aggregate');
      return;
    }
    
    // 聚合配置: 周期 -> 分钟数
    const aggregateConfigs: { tf: Timeframe; minutes: number }[] = [
      { tf: '3m', minutes: 3 },
      { tf: '5m', minutes: 5 },
      { tf: '10m', minutes: 10 },
      { tf: '15m', minutes: 15 },
      { tf: '30m', minutes: 30 },
      { tf: '1h', minutes: 60 },
      { tf: '4h', minutes: 240 },
    ];
    
    for (const { tf, minutes } of aggregateConfigs) {
      const buffer = this.priceBuffers.get(tf)!;
      buffer.clear();
      
      const periodSeconds = minutes * 60;
      let currentCandle: Candle | null = null;
      let currentPeriodStart = 0;
      
      for (const m1 of m1Candles) {
        const periodStart = Math.floor(m1.time / periodSeconds) * periodSeconds;
        
        if (currentCandle === null || periodStart !== currentPeriodStart) {
          if (currentCandle !== null) {
            buffer.push(currentCandle);
          }
          currentPeriodStart = periodStart;
          currentCandle = {
            time: periodStart,
            open: m1.open,
            high: m1.high,
            low: m1.low,
            close: m1.close,
            volume: m1.volume,
          };
        } else {
          currentCandle.high = Math.max(currentCandle.high, m1.high);
          currentCandle.low = Math.min(currentCandle.low, m1.low);
          currentCandle.close = m1.close;
          currentCandle.volume += m1.volume;
        }
      }
      
      if (currentCandle !== null) {
        buffer.push(currentCandle);
      }
      
      // 设置当前 K线
      const lastCandle = buffer.peekBack();
      if (lastCandle) {
        this.currentKlines.set(tf, lastCandle);
      }
      
      log.info(`│ ✅ ${tf}: ${buffer.length} bars aggregated from 1m`);
    }
  }

  /**
   * 从 1m K线聚合生成 10m K线 (保留兼容)
   * 每 10 根 1m K线合并为 1 根 10m K线
   */
  private aggregate10mFromM1(): void {
    const m1Buffer = this.priceBuffers.get('1m')!;
    const m10Buffer = this.priceBuffers.get('10m')!;
    m10Buffer.clear();

    const m1Candles = m1Buffer.toArray();
    if (m1Candles.length < 10) return;

    // 计算第一根 10m K线的起始时间 (对齐到 10 分钟边界)
    const firstTime = m1Candles[0].time;
    const first10mTime = Math.floor(firstTime / 600) * 600;

    let current10m: Candle | null = null;
    let current10mStart = first10mTime;

    for (const candle of m1Candles) {
      // 计算这根 1m K线属于哪个 10m 周期
      const period10m = Math.floor(candle.time / 600) * 600;

      if (current10m === null || period10m !== current10mStart) {
        // 保存前一个 10m K线
        if (current10m !== null) {
          m10Buffer.push(current10m);
        }
        // 开始新的 10m K线
        current10mStart = period10m;
        current10m = {
          time: period10m,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          volume: candle.volume,
        };
      } else {
        // 更新当前 10m K线
        current10m.high = Math.max(current10m.high, candle.high);
        current10m.low = Math.min(current10m.low, candle.low);
        current10m.close = candle.close;
        current10m.volume += candle.volume;
      }
    }

    // 保存最后一个 10m K线
    if (current10m !== null) {
      m10Buffer.push(current10m);
    }

    // 设置当前 K线
    const last10m = m10Buffer.peekBack();
    if (last10m) {
      this.currentKlines.set('10m', last10m);
    }

    log.info(`│ ✅ 10m: ${m10Buffer.length} bars aggregated from 1m`);
  }

  /**
   * 加载单个时间帧的历史数据 (兼容旧 API)
   */
  async loadHistoricalData(symbol: string, timeframe: Timeframe = '5m'): Promise<Candle[]> {
    const ccxtSymbol = this.toCcxtSymbol(symbol);
    const ohlcv = await this.exchange.fetchOHLCV(
      ccxtSymbol,
      timeframe,
      undefined,
      BUFFER_MAX_LENGTH
    );

    const candles: Candle[] = ohlcv.map((bar: ccxt.OHLCV) => ({
      time: Math.floor((bar[0] as number) / 1000),
      open: bar[1] as number,
      high: bar[2] as number,
      low: bar[3] as number,
      close: bar[4] as number,
      volume: bar[5] as number,
    }));

    const buffer = this.priceBuffers.get(timeframe)!;
    buffer.clear();
    candles.forEach(c => buffer.push(c));

    return candles;
  }

  // ============================================================
  // WebSocket 实时流 (tiagosiebler/binance - 自动心跳 + 自动重连)
  // ============================================================

  /**
   * 连接 WebSocket 实时数据流
   * 使用 okx-api WebsocketClient
   * 同时订阅 trades 和多个 candle 流
   */
  connectWebSocket(symbol: string): void {
    // 先关闭现有连接
    this.cleanupWebSocket();
    
    this.currentSymbol = symbol;
    const instId = OKX_INST_ID_MAP[symbol] || `${symbol.replace('USDT', '')}-USDT-SWAP`;

    log.info('┌─────────────────────────────────────────');
    log.info('│ Connecting WebSocket Stream (okx-api)');
    log.info(`│ Symbol: ${symbol} -> instId: ${instId}`);
    log.info(`│ OKX Streams: trades, ${OKX_TIMEFRAMES.map(tf => `candle${tf}`).join(', ')}`);
    log.info('│ Aggregated: 10m (from 1m)');
    log.info('└─────────────────────────────────────────');

    // 重置所有 CVD 状态
    this.resetAllCVD();

    // 创建 OKX WebSocket 客户端
    this.wsClient = new WebsocketClient();

    // 提高事件监听器上限
    (this.wsClient as any).setMaxListeners?.(50);
    
    // 设置事件监听
    this.wsClient.on('open', (data) => {
      log.info(`🟢 WebSocket opened: ${JSON.stringify(data)}`);
      this.isConnected = true;
    });

    // OKX 使用 update 事件接收数据
    this.wsClient.on('update', (data: OKXWSMessage) => {
      this.messageCount++;
      if (this.messageCount % 1000 === 0) {
        log.info(`📡 WS Messages received: ${this.messageCount}`);
      }
      this.handleOKXData(data);
    });

    this.wsClient.on('error', (data: any) => {
      log.error('WebSocket error', { error: data?.message || data });
    });

    this.wsClient.on('reconnecting', () => {
      log.warn('WebSocket reconnecting...');
      this.isConnected = false;
    });

    this.wsClient.on('reconnected', () => {
      log.info('🟢 WebSocket reconnected');
      this.isConnected = true;
    });

    this.wsClient.on('close', () => {
      log.warn('WebSocket closed');
      this.isConnected = false;
    });

    // 订阅 OKX 公共频道
    // Trades 流
    this.wsClient.subscribe({ channel: 'trades', instId });
    
    // Candle 流 - 订阅 OKX 原生支持的周期
    for (const tf of OKX_TIMEFRAMES) {
      // OKX candle 频道格式: candle1m, candle5m, candle15m, candle30m
      this.wsClient.subscribe({ channel: `candle${tf}`, instId });
    }

    this.isConnected = true;

    log.info('┌─────────────────────────────────────────');
    log.info('│ 🟢 WebSocket Subscriptions Initiated!');
    log.info(`│ Subscribed: ${instId} trades`);
    for (const tf of OKX_TIMEFRAMES) {
      log.info(`│ Subscribed: ${instId} candle${tf}`);
    }
    log.info('│ Aggregated: 10m (from 1m in realtime)');
    log.info('│ Auto-reconnect: ✅ Enabled');
    log.info('│ Auto-heartbeat: ✅ Enabled');
    log.info('└─────────────────────────────────────────');
  }
  
  /**
   * 清理 WebSocket 连接
   */
  private cleanupWebSocket(): void {
    if (this.wsClient) {
      try {
        // 先移除所有事件监听器 (EventEmitter 方法)
        (this.wsClient as any).removeAllListeners?.();
        // 强制关闭所有连接
        this.wsClient.closeAll(true);
      } catch (e) {
        // 忽略关闭错误
      }
      this.wsClient = null;
    }
  }

  /**
   * 处理 OKX WebSocket 数据
   */
  private handleOKXData(data: OKXWSMessage): void {
    try {
      if (!data.arg || !data.data || !Array.isArray(data.data)) {
        return;
      }
      
      const channel = data.arg.channel;
      const instId = data.arg.instId;
      
      // 检查 instId 是否匹配当前 symbol
      const expectedInstId = OKX_INST_ID_MAP[this.currentSymbol];
      if (expectedInstId && instId !== expectedInstId) {
        return;
      }
      
      if (channel === 'trades') {
        // 处理每一笔交易
        for (const trade of data.data as OKXTrade[]) {
          this.handleOKXTrade(trade);
        }
      } else if (channel.startsWith('candle')) {
        // 提取时间周期: candle1m -> 1m
        const tf = channel.replace('candle', '') as Timeframe;
        for (const candle of data.data as OKXCandle[]) {
          this.handleOKXCandle(candle, tf, instId);
        }
      }
    } catch (error) {
      log.error('Failed to process OKX WebSocket data', { error });
    }
  }

  /**
   * 处理 OKX Trade 数据
   */
  private handleOKXTrade(trade: OKXTrade): void {
    const price = parseFloat(trade.px);
    const volume = parseFloat(trade.sz);
    const tradeTimeMs = parseInt(trade.ts);

    // 存储 Tick 数据到 SQLite (3天保留)
    tickStorage.addTick({
      symbol: this.currentSymbol,
      timestamp: tradeTimeMs,
      price,
      volume,
      isBuyerMaker: trade.side === 'sell', // OKX side='sell' 表示卖方主动 = Binance m=true
    });

    // ⭐ 实时更新当前 K 线的收盘价 (OKX candle 不是每秒推送)
    this.updateCurrentKlineFromTrade(price, volume, tradeTimeMs);

    // CVD Delta: sell = -volume (taker 卖), buy = +volume (taker 买)
    const delta = trade.side === 'sell' ? -volume : volume;

    this.accumulateShadowTradeFlow(trade);

    // 更新每个时间帧的 CVD
    for (const tf of SUPPORTED_TIMEFRAMES) {
      this.updateCVDForTimeframe(tf, tradeTimeMs, delta);
    }

    this.tradeCount++;

    // 每 1000 笔交易输出一次日志
    if (this.tradeCount % 1000 === 0) {
      const cvdSummary = SUPPORTED_TIMEFRAMES
        .map(tf => {
          const state = this.cvdStates.get(tf);
          if (!state) return '';
          const sign = state.currentPeriodCVD >= 0 ? '+' : '';
          return `${tf}: ${sign}${state.currentPeriodCVD.toFixed(2)}`;
        })
        .filter(Boolean)
        .join(' | ');
      log.debug(`CVD Update | ${cvdSummary} | Trades: ${this.tradeCount}`);
    }
  }

  /**
   * 处理 OKX Candle 数据
   * OKX candle 格式: [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]
   */
  private handleOKXCandle(candle: OKXCandle, tf: Timeframe, instId: string): void {
    // 检查是否是 OKX 原生支持的时间帧
    if (!OKX_TIMEFRAMES.includes(tf)) {
      return;
    }

    const [ts, o, h, l, c, vol, , , confirm] = candle;
    const isClosed = confirm === '1';

    const candleData: Candle = {
      time: Math.floor(parseInt(ts) / 1000), // OKX ts 是毫秒
      open: parseFloat(o),
      high: parseFloat(h),
      low: parseFloat(l),
      close: parseFloat(c),
      volume: parseFloat(vol),
    };
    // v3 流因子: 1m K线携带本分钟的 taker 聚合 (来自 trades 频道)
    if (tf === '1m') {
      const flowAcc = this.flowByMinute.get(candleData.time);
      if (flowAcc || isClosed) {
        candleData.takerBuy = flowAcc?.buy ?? 0;
        candleData.tradeCount = flowAcc?.count ?? 0;
      }
    }

    // 更新当前 K 线
    this.currentKlines.set(tf, candleData);

    // 如果是 1m K线，同时更新 10m K线
    if (tf === '1m') {
      this.update10mFromM1(candleData, isClosed);
    }

    // 更新 priceBuffer
    const buffer = this.priceBuffers.get(tf)!;
    const lastCandle = buffer.peekBack();
    if (lastCandle && lastCandle.time === candleData.time) {
      buffer.pop();
    }
    buffer.push(candleData);

    // 保持缓冲区长度限制
    if (buffer.length > BUFFER_MAX_LENGTH) {
      buffer.shift();
    }

    if (tf === '1m' && isClosed) this.handleConfirmedM1ForShadow(candleData);

    // K 线完结时输出日志并保存到 SQLite
    if (isClosed) {
      // 1m K线完结时保存到 SQLite
      if (tf === '1m') {
        klineSqliteService.addKline(this.currentSymbol, candleData);
      }
      
      log.debug(
        `🕯️ Kline [${tf}] Closed | ` +
        `Time: ${new Date(candleData.time * 1000).toLocaleTimeString()} | ` +
        `O: ${candleData.open} H: ${candleData.high} L: ${candleData.low} C: ${candleData.close} | ` +
        `Vol: ${candleData.volume.toFixed(2)}`
      );
    }
  }

  private handleConfirmedM1ForShadow(candle: Candle): void {
    for (const [time, pending] of this.pendingConfirmedM1) {
      if (time >= candle.time) continue;
      const flow = this.flowByMinute.get(time);
      if (this.validPositiveFlow(pending.volume, flow)) {
        this.appendFinalizedM1({
          ...pending,
          takerBuy: flow.buy,
          tradeCount: flow.count,
        });
        this.pendingConfirmedM1.delete(time);
        this.flowByMinute.delete(time);
      }
    }

    if (
      this.pendingConfirmedM1.has(candle.time)
      || this.hasFinalizedM1(candle.time)
    ) return;
    const flow = this.flowByMinute.get(candle.time);
    if (candle.volume === 0) {
      const noFlow = flow === undefined
        || (
          flow.buy === 0
          && flow.total === 0
          && flow.count === 0
          && flow.tradeIds.size === 0
          && !flow.overflowed
        );
      if (noFlow) {
        this.appendFinalizedM1({
          ...candle,
          takerBuy: 0,
          tradeCount: 0,
        });
        this.flowByMinute.delete(candle.time);
      }
      return;
    }
    if (!Number.isFinite(candle.volume) || candle.volume < 0) return;
    if (!this.pendingConfirmedM1.has(candle.time)) {
      this.pendingConfirmedM1.set(candle.time, {
        time: candle.time,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
      });
      while (this.pendingConfirmedM1.size > SHADOW_FLOW_MAX_MINUTES) {
        const oldest = this.pendingConfirmedM1.keys().next().value as number;
        this.pendingConfirmedM1.delete(oldest);
        this.flowByMinute.delete(oldest);
      }
    }
  }

  private accumulateShadowTradeFlow(trade: OKXTrade): void {
    const size = Number(trade.sz);
    const timestampMs = Number(trade.ts);
    if (
      typeof trade.tradeId !== 'string'
      || !SHADOW_TRADE_ID.test(trade.tradeId)
      || !Number.isFinite(size)
      || size < 0
      || !Number.isInteger(timestampMs)
      || timestampMs <= 0
      || (trade.side !== 'buy' && trade.side !== 'sell')
    ) return;

    const minuteSec = Math.floor(timestampMs / 60_000) * 60;
    if (this.hasFinalizedM1(minuteSec)) return;
    const flow = this.flowByMinute.get(minuteSec) ?? {
      buy: 0,
      total: 0,
      count: 0,
      tradeIds: new Set<string>(),
      overflowed: false,
    };
    if (flow.tradeIds.has(trade.tradeId)) return;
    if (flow.tradeIds.size >= SHADOW_FLOW_MAX_IDS_PER_MINUTE) {
      flow.overflowed = true;
      this.flowByMinute.set(minuteSec, flow);
      return;
    }
    flow.tradeIds.add(trade.tradeId);
    flow.total += size;
    if (trade.side === 'buy') flow.buy += size;
    flow.count += 1;
    this.flowByMinute.set(minuteSec, flow);
    while (this.flowByMinute.size > SHADOW_FLOW_MAX_MINUTES) {
      const oldest = this.flowByMinute.keys().next().value as number;
      this.flowByMinute.delete(oldest);
      this.pendingConfirmedM1.delete(oldest);
    }
  }

  private validPositiveFlow(
    volume: number,
    flow: ShadowMinuteFlow | undefined,
  ): flow is ShadowMinuteFlow {
    // OKX volume and trade-size sums must agree within 1e-9 absolute/relative.
    const tolerance = Math.max(
      SHADOW_FLOW_VOLUME_TOLERANCE,
      Math.abs(volume) * SHADOW_FLOW_VOLUME_TOLERANCE,
    );
    return volume > 0
      && flow !== undefined
      && !flow.overflowed
      && Number.isFinite(flow.buy)
      && Number.isFinite(flow.total)
      && flow.buy >= 0
      && flow.total >= 0
      && flow.buy <= flow.total
      && Number.isInteger(flow.count)
      && flow.count > 0
      && flow.count === flow.tradeIds.size
      && [...flow.tradeIds].every((tradeId) => SHADOW_TRADE_ID.test(tradeId))
      && Math.abs(flow.total - volume) <= tolerance;
  }

  private hasFinalizedM1(time: number): boolean {
    return this.finalizedPriceBuffers.get('1m')!
      .toArray().some((item) => item.time === time);
  }

  private appendFinalizedM1(candle: Candle): void {
    const finalized = this.finalizedPriceBuffers.get('1m')!;
    if (this.hasFinalizedM1(candle.time)) return;
    finalized.push({ ...candle });
    if (finalized.length > BUFFER_MAX_LENGTH) finalized.shift();
  }

  /**
   * 处理 WebSocket 数据 (保留用于兼容旧代码)
   */
  private handleWsData(data: any): void {
    // 旧的 Binance 格式处理，现在已不使用
    log.warn('handleWsData called but should use handleOKXData for OKX');
  }

  // ============================================================
  // CVD 核心算法 - 多周期独立累加
  // ============================================================

  /**
   * 更新指定时间帧的 CVD
   */
  private updateCVDForTimeframe(tf: Timeframe, tradeTimeMs: number, delta: number): void {
    const tfMs = TIMEFRAME_MS[tf];
    const periodTimestamp = Math.floor(tradeTimeMs / tfMs) * (tfMs / 1000); // 秒级时间戳
    const state = this.cvdStates.get(tf)!;

    // 检查是否进入新的周期
    if (periodTimestamp !== state.periodTimestamp && state.periodTimestamp !== 0) {
      this.closeCVDPeriod(tf);
    }

    // 更新当前周期时间戳
    state.periodTimestamp = periodTimestamp;

    // 累加 CVD
    state.currentPeriodCVD += delta;
    state.cumulativeCVD += delta;
  }

  /**
   * 封存指定时间帧的 CVD 周期
   */
  private closeCVDPeriod(tf: Timeframe): void {
    const state = this.cvdStates.get(tf)!;
    const buffer = this.cvdBuffers.get(tf)!;

    const cvdBar: CVDBar = {
      time: state.periodTimestamp,
      value: state.currentPeriodCVD,
      cumulative: state.cumulativeCVD,
    };

    buffer.push(cvdBar);

    // 保持缓冲区长度限制
    if (buffer.length > BUFFER_MAX_LENGTH) {
      buffer.shift();
    }

    // 使用 debug 级别减少日志输出频率
    const direction = state.currentPeriodCVD >= 0 ? '📈' : '📉';
    log.debug(
      `${direction} CVD [${tf}] Closed | ` +
      `Time: ${new Date(state.periodTimestamp * 1000).toLocaleTimeString()} | ` +
      `Value: ${state.currentPeriodCVD >= 0 ? '+' : ''}${state.currentPeriodCVD.toFixed(4)} | ` +
      `Cumulative: ${state.cumulativeCVD >= 0 ? '+' : ''}${state.cumulativeCVD.toFixed(4)}`
    );

    // 保存 CVD 到 SQLite (主存储)
    klineSqliteService.addCVD(this.currentSymbol, tf, cvdBar);

    // 保存 CVD 到 Redis (缓存，可选)
    this.saveCVDToRedis(tf);

    // 重置当前周期 CVD
    state.currentPeriodCVD = 0;
  }

  /**
   * 从实时成交更新当前 K 线的收盘价
   * OKX candle 频道不是每秒推送，所以用 trades 流实时更新
   */
  private updateCurrentKlineFromTrade(price: number, volume: number, tradeTimeMs: number): void {
    // 更新所有时间周期的当前 K 线
    for (const tf of SUPPORTED_TIMEFRAMES) {
      const currentKline = this.currentKlines.get(tf);
      if (!currentKline) continue;
      
      // 检查该交易是否属于当前 K 线周期
      const tfMs = TIMEFRAME_MS[tf];
      const tradePeriod = Math.floor(tradeTimeMs / tfMs) * (tfMs / 1000);
      
      if (currentKline.time === tradePeriod) {
        // 更新当前 K 线
        currentKline.close = price;
        currentKline.high = Math.max(currentKline.high, price);
        currentKline.low = Math.min(currentKline.low, price);
        // 注意: 我们不在这里累加 volume，因为 OKX candle 会推送完整的 volume
        
        // 同步更新 buffer 中最后一根 K 线
        const buffer = this.priceBuffers.get(tf)!;
        const lastInBuffer = buffer.peekBack();
        if (lastInBuffer && lastInBuffer.time === tradePeriod) {
          lastInBuffer.close = price;
          lastInBuffer.high = Math.max(lastInBuffer.high, price);
          lastInBuffer.low = Math.min(lastInBuffer.low, price);
        }
      }
    }
  }

  /**
   * 保存 CVD 数据到 Redis
   */
  private async saveCVDToRedis(tf: Timeframe): Promise<void> {
    try {
      const cvdBars = this.cvdBuffers.get(tf)?.toArray() || [];
      await redisService.saveCVD(this.currentSymbol, tf, cvdBars);
    } catch (error) {
      log.error(`Failed to save CVD [${tf}] to Redis`, { error });
    }
  }

  /**
   * 从 SQLite 加载 CVD 数据 (优先使用 SQLite，回退到 Redis)
   */
  private async loadCVDFromStorage(symbol: string): Promise<void> {
    log.info('┌─────────────────────────────────────────');
    log.info('│ Loading CVD from SQLite / Redis...');

    for (const tf of SUPPORTED_TIMEFRAMES) {
      try {
        // 优先从 SQLite 加载
        let cvdBars = klineSqliteService.getCVD(symbol, tf, BUFFER_MAX_LENGTH);
        let source = 'SQLite';

        // 如果 SQLite 没有数据，尝试从 Redis 加载
        if (cvdBars.length === 0) {
          const redisBars = await redisService.loadCVD(symbol, tf);
          if (redisBars && redisBars.length > 0) {
            cvdBars = redisBars;
            source = 'Redis';
            // 迁移 Redis 数据到 SQLite
            klineSqliteService.addCVDs(symbol, tf, cvdBars);
            log.info(`│ 📦 ${tf}: Migrated ${cvdBars.length} CVD bars from Redis to SQLite`);
          }
        }

        if (cvdBars.length > 0) {
          const buffer = this.cvdBuffers.get(tf)!;
          buffer.clear();
          cvdBars.forEach(bar => buffer.push(bar));
          
          // 恢复累计 CVD 状态
          const lastBar = cvdBars[cvdBars.length - 1];
          const state = this.cvdStates.get(tf)!;
          state.cumulativeCVD = lastBar.cumulative;
          state.periodTimestamp = lastBar.time;
          
          log.info(`│ ✅ ${tf}: ${cvdBars.length} CVD bars loaded from ${source} (cumulative: ${lastBar.cumulative.toFixed(2)})`);
        } else {
          log.info(`│ ⚠️ ${tf}: No CVD data found`);
        }
      } catch (error) {
        log.warn(`│ ❌ ${tf}: Failed to load CVD`, { error });
      }
    }
    log.info('└─────────────────────────────────────────');
  }

  /**
   * 从 Redis 加载 CVD 数据 (已废弃，使用 loadCVDFromStorage)
   * @deprecated
   */
  private async loadCVDFromRedis(symbol: string): Promise<void> {
    return this.loadCVDFromStorage(symbol);
  }

  /**
   * 从 1m K线实时更新 10m K线
   * @param m1Candle 1分钟K线数据
   * @param isClosed 1分钟K线是否收盘
   */
  private update10mFromM1(m1Candle: Candle, isClosed: boolean): void {
    // 计算 10m 周期的起始时间戳 (对齐到 10 分钟边界)
    const tenMinPeriod = Math.floor(m1Candle.time / 600) * 600;
    
    // 获取当前 10m K线
    const current10m = this.currentKlines.get('10m');
    
    // 获取 10m buffer
    const buffer10m = this.priceBuffers.get('10m')!;
    
    if (!current10m || current10m.time !== tenMinPeriod) {
      // 新的 10m 周期开始
      // 先保存旧的 10m K线到 buffer (如果存在)
      if (current10m) {
        const lastInBuffer = buffer10m.peekBack();
        if (!lastInBuffer || lastInBuffer.time !== current10m.time) {
          buffer10m.push(current10m);
          if (buffer10m.length > BUFFER_MAX_LENGTH) {
            buffer10m.shift();
          }
          log.debug(
            `🕯️ Kline [10m] Closed (aggregated) | ` +
            `Time: ${new Date(current10m.time * 1000).toLocaleTimeString()} | ` +
            `O: ${current10m.open} H: ${current10m.high} L: ${current10m.low} C: ${current10m.close} | ` +
            `Vol: ${current10m.volume.toFixed(2)}`
          );
        }
      }
      
      // 创建新的 10m K线
      const new10m: Candle = {
        time: tenMinPeriod,
        open: m1Candle.open,
        high: m1Candle.high,
        low: m1Candle.low,
        close: m1Candle.close,
        volume: m1Candle.volume,
      };
      this.currentKlines.set('10m', new10m);
    } else {
      // 更新现有 10m K线
      const updated10m: Candle = {
        time: tenMinPeriod,
        open: current10m.open, // 保持原有开盘价
        high: Math.max(current10m.high, m1Candle.high),
        low: Math.min(current10m.low, m1Candle.low),
        close: m1Candle.close, // 最新收盘价
        volume: current10m.volume + (isClosed ? m1Candle.volume : 0), // 只在1m收盘时累加成交量
      };
      this.currentKlines.set('10m', updated10m);
      
      // 同时更新 buffer 中最后一根（如果是同一周期）
      const lastInBuffer = buffer10m.peekBack();
      if (lastInBuffer && lastInBuffer.time === tenMinPeriod) {
        buffer10m.pop();
        buffer10m.push(updated10m);
      }
    }
  }

  // ============================================================
  // 启动方法
  // ============================================================

  /**
   * 启动市场数据服务 (多时间帧)
   */
  async start(symbol: string): Promise<void> {
    log.info('═══════════════════════════════════════════');
    log.info('  🚀 Starting MarketService (Multi-TF)...');
    log.info(`  Symbol: ${symbol}`);
    log.info(`  Timeframes: ${SUPPORTED_TIMEFRAMES.join(', ')}`);
    log.info('═══════════════════════════════════════════');

    try {
      // Step 1: 并行加载所有时间帧的历史数据
      await this.loadAllHistoricalData(symbol);

      // Step 2: 连接 WebSocket (会重置 CVD 状态)
      this.connectWebSocket(symbol);

      // Step 3: 加载 CVD 数据 (必须在 WebSocket 连接之后，因为 connectWebSocket 会重置 CVD)
      await this.loadCVDFromStorage(symbol);

      log.info('═══════════════════════════════════════════');
      log.info('  ✅ MarketService Started Successfully!');
      log.info('  Multi-timeframe data pipeline is active.');
      log.info('═══════════════════════════════════════════');
    } catch (error) {
      log.error('❌ Failed to start MarketService', { error });
      throw error;
    }
  }

  // ============================================================
  // 数据访问接口 (多时间帧)
  // ============================================================

  /**
   * 获取指定时间帧的 K 线缓冲区
   */
  getPriceBuffer(tf: Timeframe = '5m'): Candle[] {
    return this.priceBuffers.get(tf)?.toArray() || [];
  }

  /** Return only candles explicitly confirmed final by the exchange stream. */
  getFinalizedPriceBuffer(tf: Timeframe = '1m'): Candle[] {
    return this.finalizedPriceBuffers.get(tf)?.toArray().map((bar) => ({ ...bar })) || [];
  }

  /**
   * 获取指定时间帧的 CVD 缓冲区
   */
  getCVDBuffer(tf: Timeframe = '5m'): CVDBar[] {
    return this.cvdBuffers.get(tf)?.toArray() || [];
  }

  /**
   * 获取指定时间帧的当前 K 线
   */
  getCurrentKline(tf: Timeframe = '5m'): Candle | null {
    return this.currentKlines.get(tf) || null;
  }

  /**
   * 获取指定时间帧的当前 CVD 状态
   */
  getCurrentCVD(tf: Timeframe = '5m'): { value: number; cumulative: number; time: number } {
    const state = this.cvdStates.get(tf);
    if (!state) {
      return { value: 0, cumulative: 0, time: 0 };
    }
    return {
      value: state.currentPeriodCVD,
      cumulative: state.cumulativeCVD,
      time: state.periodTimestamp,
    };
  }

  /**
   * 获取指定时间帧的收盘价数组
   */
  getCloses(tf: Timeframe = '5m'): number[] {
    return this.getPriceBuffer(tf).map(c => c.close);
  }

  /**
   * 获取指定时间帧的最高价数组
   */
  getHighs(tf: Timeframe = '5m'): number[] {
    return this.getPriceBuffer(tf).map(c => c.high);
  }

  /**
   * 获取指定时间帧的最低价数组
   */
  getLows(tf: Timeframe = '5m'): number[] {
    return this.getPriceBuffer(tf).map(c => c.low);
  }

  /**
   * 获取指定时间帧的成交量数组
   */
  getVolumes(tf: Timeframe = '5m'): number[] {
    return this.getPriceBuffer(tf).map(c => c.volume);
  }

  /**
   * 高效获取最后 N 条 K 线 (不需要全量转换)
   */
  getLastNKlines(tf: Timeframe, limit: number): Candle[] {
    const buffer = this.priceBuffers.get(tf);
    if (!buffer || buffer.length === 0) return [];
    
    const result: Candle[] = [];
    const len = buffer.length;
    const start = Math.max(0, len - limit);
    
    for (let i = start; i < len; i++) {
      result.push(buffer.peekAt(i)!);
    }
    return result;
  }

  /**
   * 高效获取最后 N 条 CVD
   */
  getLastNCVD(tf: Timeframe, limit: number): CVDBar[] {
    const buffer = this.cvdBuffers.get(tf);
    if (!buffer || buffer.length === 0) return [];
    
    const result: CVDBar[] = [];
    const len = buffer.length;
    const start = Math.max(0, len - limit);
    
    for (let i = start; i < len; i++) {
      result.push(buffer.peekAt(i)!);
    }
    return result;
  }

  /**
   * 获取指定时间之前的 K 线数据 (用于懒加载历史数据)
   * @param tf 时间帧
   * @param endTime 结束时间戳 (秒), 返回此时间之前的数据
   * @param limit 返回数量限制
   */
  getKlinesBeforeTime(tf: Timeframe, endTime: number, limit: number): Candle[] {
    const buffer = this.priceBuffers.get(tf);
    if (!buffer || buffer.length === 0) return [];
    
    // 二分查找 endTime 的位置
    let left = 0, right = buffer.length - 1;
    while (left < right) {
      const mid = Math.floor((left + right + 1) / 2);
      if (buffer.peekAt(mid)!.time < endTime) {
        left = mid;
      } else {
        right = mid - 1;
      }
    }
    
    // 确认找到的位置是否有效
    if (buffer.peekAt(left)!.time >= endTime) {
      return [];
    }
    
    // 从 left 往前取 limit 条
    const result: Candle[] = [];
    const start = Math.max(0, left - limit + 1);
    for (let i = start; i <= left; i++) {
      result.push(buffer.peekAt(i)!);
    }
    return result;
  }

  /**
   * 智能懒加载：当内存不足时，从 SQLite 读取更早的 1m，并按需聚合为 tf
   */
  getKlinesBeforeTimeSmart(tf: Timeframe, endTime: number, limit: number): Candle[] {
    // 先从内存中取一部分
    const fromBuffer = this.getKlinesBeforeTime(tf, endTime, limit);
    if (fromBuffer.length >= limit) return fromBuffer;

    const missing = limit - fromBuffer.length;
    const earliestInBuffer = fromBuffer.length > 0 ? fromBuffer[0].time : endTime;

    if (tf === '1m') {
      // 直接从 SQLite 取更早的 1m
      const older = klineSqliteService.getKlinesBefore(this.currentSymbol, earliestInBuffer, missing);
      return [...older, ...fromBuffer].slice(-limit);
    }

    // 其他周期：从 SQLite 取对应分钟数的 1m，并本地聚合
    const periodSeconds = Math.floor(TIMEFRAME_MS[tf] / 1000);
    const rangeStart = earliestInBuffer - missing * periodSeconds;
    const startAligned = Math.floor(rangeStart / periodSeconds) * periodSeconds;

    const m1Range = klineSqliteService.getKlinesByTimeRange(
      this.currentSymbol,
      startAligned,
      earliestInBuffer - 1
    );

    if (m1Range.length === 0) {
      // DB 没有，直接返回已有部分
      return fromBuffer;
    }

    const aggregated = this.aggregateFromM1Range(m1Range, periodSeconds, earliestInBuffer);
    const need = Math.min(missing, aggregated.length);
    const older = aggregated.slice(-need);
    return [...older, ...fromBuffer].slice(-limit);
  }

  /**
   * 将一段 1m 序列聚合为 periodSeconds 周期，且只返回 endTime 之前已完成的 K 线
   * aggregatedBar.time 表示周期起始（秒）
   */
  private aggregateFromM1Range(m1: Candle[], periodSeconds: number, endTime: number): Candle[] {
    if (m1.length === 0) return [];

    const result: Candle[] = [];
    let current: Candle | null = null;
    let currentStart = 0;

    for (const c of m1) {
      const periodStart = Math.floor(c.time / periodSeconds) * periodSeconds;

      if (current === null || periodStart !== currentStart) {
        if (current !== null) {
          // 只有完整周期且结束时间 <= endTime 的才保留
          if (currentStart + periodSeconds <= endTime) {
            result.push(current);
          }
        }
        currentStart = periodStart;
        current = {
          time: periodStart,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        };
      } else {
        current.high = Math.max(current.high, c.high);
        current.low = Math.min(current.low, c.low);
        current.close = c.close;
        current.volume += c.volume;
      }
    }

    // 最后一根（如果完整并且结束 <= endTime）
    if (current && currentStart + periodSeconds <= endTime) {
      result.push(current);
    }

    return result;
  }

  /**
   * 获取指定时间之前的 CVD 数据 (用于懒加载历史数据, 使用二分查找优化)
   */
  getCVDBeforeTime(tf: Timeframe, endTime: number, limit: number): CVDBar[] {
    const buffer = this.cvdBuffers.get(tf);
    if (!buffer || buffer.length === 0) return [];
    
    // 二分查找 endTime 的位置
    let left = 0, right = buffer.length - 1;
    while (left < right) {
      const mid = Math.floor((left + right + 1) / 2);
      if (buffer.peekAt(mid)!.time < endTime) {
        left = mid;
      } else {
        right = mid - 1;
      }
    }
    
    // 确认找到的位置是否有效
    if (buffer.peekAt(left)!.time >= endTime) {
      return [];
    }
    
    // 从 left 往前取 limit 条
    const result: CVDBar[] = [];
    const start = Math.max(0, left - limit + 1);
    for (let i = start; i <= left; i++) {
      result.push(buffer.peekAt(i)!);
    }
    return result;
  }

  /**
   * 获取指定时间帧的最新价格（实时）
   * 优先返回正在进行的 K 线的实时价格，否则返回 buffer 中最后一根 K 线的收盘价
   */
  getLatestPrice(tf: Timeframe = '5m'): number | null {
    // 优先使用当前正在进行的 K 线的实时价格
    const currentKline = this.currentKlines.get(tf);
    if (currentKline) {
      return currentKline.close;
    }
    // 否则使用 buffer 中最后一根已完成 K 线的收盘价
    const buffer = this.priceBuffers.get(tf);
    const last = buffer?.peekBack();
    return last ? last.close : null;
  }

  /**
   * 获取指定时间点的价格 (用于二元期权结算)
   * 查找包含该时间戳的 1m K线 的收盘价
   * @param timestamp 时间戳 (毫秒)
   * @returns 该时刻的价格，如果找不到则返回 null
   */
  getPriceAtTime(timestamp: number): number | null {
    // 使用 1m K线来获取最精确的价格
    const buffer = this.priceBuffers.get('1m');
    if (!buffer || buffer.length === 0) return null;

    // 将毫秒时间戳转换为秒，并对齐到分钟
    const targetTimeSec = Math.floor(timestamp / 1000 / 60) * 60;
    
    // 二分查找目标 K线
    let left = 0, right = buffer.length - 1;
    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      const kline = buffer.peekAt(mid)!;
      
      if (kline.time === targetTimeSec) {
        // 找到精确匹配
        return kline.close;
      } else if (kline.time < targetTimeSec) {
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }
    
    // 如果没有精确匹配，使用最接近的那根 K线
    // right 现在指向小于目标时间的最后一根 K线
    if (right >= 0 && right < buffer.length) {
      const kline = buffer.peekAt(right)!;
      // 检查是否在合理范围内 (2分钟以内)
      if (Math.abs(kline.time - targetTimeSec) <= 120) {
        return kline.close;
      }
    }
    
    // 如果还找不到，检查 left 位置
    if (left >= 0 && left < buffer.length) {
      const kline = buffer.peekAt(left)!;
      if (Math.abs(kline.time - targetTimeSec) <= 120) {
        return kline.close;
      }
    }
    
    return null;
  }

  /**
   * 获取所有时间帧的缓冲区长度
   */
  getBufferLength(tf?: Timeframe): { price: number; cvd: number } {
    if (tf) {
      return {
        price: this.priceBuffers.get(tf)?.length || 0,
        cvd: this.cvdBuffers.get(tf)?.length || 0,
      };
    }
    // 返回第一个时间帧的长度 (兼容旧 API)
    const firstTf = SUPPORTED_TIMEFRAMES[0];
    return {
      price: this.priceBuffers.get(firstTf)?.length || 0,
      cvd: this.cvdBuffers.get(firstTf)?.length || 0,
    };
  }

  /**
   * 获取所有时间帧的缓冲区长度 (详细)
   */
  getAllBufferLengths(): Record<Timeframe, { price: number; cvd: number }> {
    const result: Record<string, { price: number; cvd: number }> = {};
    for (const tf of SUPPORTED_TIMEFRAMES) {
      result[tf] = {
        price: this.priceBuffers.get(tf)?.length || 0,
        cvd: this.cvdBuffers.get(tf)?.length || 0,
      };
    }
    return result as Record<Timeframe, { price: number; cvd: number }>;
  }

  /**
   * 获取连接状态
   */
  getConnectionStatus(): { connected: boolean; symbol: string; timeframes: Timeframe[] } {
    return {
      connected: this.isConnected,
      symbol: this.currentSymbol,
      timeframes: [...SUPPORTED_TIMEFRAMES],
    };
  }

  // ============================================================
  // 工具方法
  // ============================================================

  /**
   * 重置所有 CVD 状态
   */
  private resetAllCVD(): void {
    for (const tf of SUPPORTED_TIMEFRAMES) {
      const state = this.cvdStates.get(tf)!;
      state.periodTimestamp = 0;
      state.currentPeriodCVD = 0;
      state.cumulativeCVD = 0;
      this.cvdBuffers.get(tf)!.clear();
    }
    this.tradeCount = 0;
    log.info('All CVD states reset');
  }

  /**
   * 断开连接
   */
  async disconnect(): Promise<void> {
    // 关闭 OKX WebSocket
    this.cleanupWebSocket();
    this.isConnected = false;
    
    // 关闭 ccxt exchange (如果有活跃连接)
    try {
      if (this.exchange && typeof (this.exchange as any).close === 'function') {
        await (this.exchange as any).close();
      }
    } catch (e) {
      // 忽略关闭错误
    }
    
    log.info('WebSocket disconnected');
  }

  /**
   * 切换交易对 - 重新加载历史数据并重新连接 WebSocket
   */
  async switchSymbol(newSymbol: string): Promise<void> {
    if (newSymbol === this.currentSymbol) {
      log.info(`Symbol ${newSymbol} is already subscribed, skipping switch`);
      return;
    }

    log.info('═══════════════════════════════════════════');
    log.info(`  🔄 Switching Symbol: ${this.currentSymbol} -> ${newSymbol}`);
    log.info('═══════════════════════════════════════════');

    // Step 1: 重新加载历史数据
    await this.loadAllHistoricalData(newSymbol);

    // Step 2: 从 Redis 加载 CVD 数据
    await this.loadCVDFromRedis(newSymbol);

    // Step 3: 重新连接 WebSocket
    this.connectWebSocket(newSymbol);

    log.info('═══════════════════════════════════════════');
    log.info(`  ✅ Symbol Switched to ${newSymbol}`);
    log.info('═══════════════════════════════════════════');
  }

  /**
   * 获取当前订阅的交易对
   */
  getCurrentSymbol(): string {
    return this.currentSymbol;
  }

  /**
   * 转换为 ccxt 格式的交易对
   */
  private toCcxtSymbol(symbol: string): string {
    const base = symbol.replace('USDT', '');
    return `${base}/USDT:USDT`;
  }

  // ============================================================
  // 兼容旧 API (单时间帧)
  // ============================================================

  async fetchHistory(symbol: string, timeframe: Timeframe = '5m'): Promise<Candle[]> {
    return this.loadHistoricalData(symbol, timeframe);
  }

  connectStream(symbol: string): void {
    this.connectWebSocket(symbol);
  }
}

// ============================================================
// MarketServiceManager - 多币种管理器
// ============================================================

class MarketServiceManager {
  private services: Map<string, MarketService> = new Map();
  private initialized = false;

  /**
   * 获取指定币种的 MarketService
   */
  get(symbol: string): MarketService | undefined {
    return this.services.get(symbol);
  }

  /**
   * 获取或创建指定币种的 MarketService
   */
  getOrCreate(symbol: string): MarketService {
    let service = this.services.get(symbol);
    if (!service) {
      service = new MarketService(symbol);
      this.services.set(symbol, service);
    }
    return service;
  }

  /**
   * 获取所有已初始化的币种
   */
  getAllSymbols(): string[] {
    return Array.from(this.services.keys());
  }

  /**
   * 获取所有 MarketService 实例
   */
  getAll(): MarketService[] {
    return Array.from(this.services.values());
  }

  /**
   * 检查是否已初始化
   */
  isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * 标记为已初始化
   */
  setInitialized(): void {
    this.initialized = true;
  }
}

// 导出全局管理器
export const marketServiceManager = new MarketServiceManager();

// 兼容旧代码 - 获取默认币种 (BTCUSDT) 的服务
export const marketService = marketServiceManager.getOrCreate('BTCUSDT');

/**
 * 获取指定币种的 MarketService
 */
export function getMarketService(symbol: string): MarketService {
  return marketServiceManager.getOrCreate(symbol);
}
