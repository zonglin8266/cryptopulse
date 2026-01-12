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
import { WebsocketClient } from 'binance';
import Denque from 'denque';
import { SUPPORTED_TIMEFRAMES, BINANCE_TIMEFRAMES, TIMEFRAME_MS, type Timeframe } from '../config/index.js';
import { log } from '../utils/logger.js';
import { RedisService } from './RedisService.js';
import { klineStorage } from './KlineStorageService.js';
import type { Candle, AggTrade, KlineEvent, CVDBar } from '../types/index.js';

// Redis 服务实例
const redisService = RedisService.getInstance();

// 缓冲区最大长度
const BUFFER_MAX_LENGTH = 1000;

// CVD 状态接口
interface CVDState {
  periodTimestamp: number;  // 当前周期的时间戳 (秒)
  currentPeriodCVD: number; // 当前周期累计的 CVD
  cumulativeCVD: number;    // 全局累计 CVD
}

export class MarketService {
  // === ccxt 实例 (使用普通 REST API) ===
  private exchange: ccxt.binance;

  // === WebSocket (tiagosiebler/binance - 自动心跳 + 自动重连) ===
  private wsClient: WebsocketClient | null = null;
  private isConnected = false;

  // === 多时间帧数据缓冲区 ===
  private priceBuffers: Map<Timeframe, Denque<Candle>> = new Map();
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
    // 初始化 ccxt (使用普通 REST API，无需 API Key)
    this.exchange = new ccxt.binance({
      enableRateLimit: true,
      options: {
        defaultType: 'future', // 使用 USD-M 合约市场
      },
    });

    // 初始化所有时间帧的缓冲区
    for (const tf of SUPPORTED_TIMEFRAMES) {
      this.priceBuffers.set(tf, new Denque<Candle>());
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
   * 并行加载所有时间帧的历史数据 (异步懒加载模式)
   * 
   * 加载策略:
   * 1. 第一阶段 (快速启动): 加载缓存 + 最新 1000 条数据
   * 2. 第二阶段 (后台补充): 异步加载剩余历史数据
   */
  async loadAllHistoricalData(symbol: string): Promise<void> {
    log.info('┌─────────────────────────────────────────');
    log.info('│ Loading Historical Data (Lazy Loading Mode)');
    log.info(`│ Symbol: ${symbol}`);
    log.info(`│ Timeframes: ${SUPPORTED_TIMEFRAMES.join(', ')}`);
    log.info('│ Phase 1: Quick start with cache + latest data');
    log.info('│ Phase 2: Background loading for 3 months history');
    log.info('└─────────────────────────────────────────');

    // 初始化存储服务
    await klineStorage.init();
    
    // 初始化后台加载状态
    for (const tf of SUPPORTED_TIMEFRAMES) {
      this.backgroundLoadingStatus.set(tf, 'idle');
    }

    const startTime = Date.now();
    const ccxtSymbol = this.toCcxtSymbol(symbol);

    // ========== Phase 1: 快速启动 ==========
    // 加载缓存 + 最新 1000 条数据
    const quickLoadPromises = BINANCE_TIMEFRAMES.map(async (tf) => {
      try {
        // Step 1: 从文件加载现有数据
        let existingKlines = await klineStorage.loadKlines(symbol, tf);
        let allKlines: Candle[] = existingKlines || [];
        const existingCount = allKlines.length;

        // Step 2: 尝试加载最新数据
        let latestCandles: Candle[] = [];
        try {
          const latestKlines = await this.exchange.fetchOHLCV(
            ccxtSymbol,
            tf,
            undefined,
            1000
          );
          
          latestCandles = latestKlines.map((bar: ccxt.OHLCV) => ({
            time: Math.floor((bar[0] as number) / 1000),
            open: bar[1] as number,
            high: bar[2] as number,
            low: bar[3] as number,
            close: bar[4] as number,
            volume: bar[5] as number,
          }));
          
          // 合并数据
          allKlines = [...allKlines, ...latestCandles];
          allKlines = this.deduplicateAndSort(allKlines);
          
          // 保存到文件 (包含新加载的数据)
          await klineStorage.saveKlines(symbol, tf, allKlines);
        } catch (apiError) {
          // API 失败时，使用缓存数据继续
          log.warn(`│ ⚠️ ${tf}: API failed, using cache only (${existingCount} bars)`, { error: apiError });
        }

        // Step 3: 存入 priceBuffer
        const buffer = this.priceBuffers.get(tf)!;
        buffer.clear();
        allKlines.forEach(c => buffer.push(c));

        // 如果有数据，视为成功
        if (allKlines.length > 0) {
          log.info(`│ ✅ ${tf}: ${allKlines.length} bars ready (缓存 ${existingCount} + 最新 ${latestCandles.length})`);
          return { tf, count: allKlines.length, success: true };
        } else {
          log.error(`│ ❌ ${tf}: No data available`);
          return { tf, count: 0, success: false };
        }
      } catch (error) {
        log.error(`│ ❌ ${tf}: Failed to quick load`, { error });
        return { tf, count: 0, success: false };
      }
    });

    const results = await Promise.all(quickLoadPromises);
    const elapsed = Date.now() - startTime;

    // 检查是否有足够的数据启动 (至少有缓存数据)
    const failed = results.filter(r => !r.success);
    if (failed.length > 0 && failed.length === BINANCE_TIMEFRAMES.length) {
      throw new Error(`No data available for any timeframe: ${failed.map(f => f.tf).join(', ')}`);
    }

    // 从 1m K线聚合生成 10m K线
    this.aggregate10mFromM1();
    
    // 保存 10m 数据到文件
    const m10Buffer = this.priceBuffers.get('10m')!;
    await klineStorage.saveKlines(symbol, '10m', m10Buffer.toArray());

    log.info('┌─────────────────────────────────────────');
    log.info('│ ✅ Phase 1 Complete - Service Ready!');
    for (const tf of SUPPORTED_TIMEFRAMES) {
      const buffer = this.priceBuffers.get(tf)!;
      const lastCandle = buffer.peekBack();
      const firstCandle = buffer.peekFront();
      if (lastCandle && firstCandle) {
        const days = Math.round((lastCandle.time - firstCandle.time) / 86400);
        log.info(`│ ${tf}: ${buffer.length} bars (~${days} days)`);
      }
    }
    log.info(`│ Quick Start Time: ${elapsed}ms`);
    log.info('└─────────────────────────────────────────');
    
    // ========== Phase 2: 后台加载 ==========
    // 异步加载剩余历史数据 (不阻塞服务启动)
    this.startBackgroundLoading(symbol, ccxtSymbol);
  }
  
  /**
   * 后台加载历史数据 (异步，不阻塞主流程)
   */
  private async startBackgroundLoading(symbol: string, ccxtSymbol: string): Promise<void> {
    log.info('┌─────────────────────────────────────────');
    log.info('│ 🔄 Starting Background History Loading...');
    log.info('└─────────────────────────────────────────');
    
    // 按优先级顺序加载: 30m -> 15m -> 5m -> 1m (大周期优先，数据量小)
    const loadOrder: Timeframe[] = ['30m', '15m', '5m', '1m'];
    
    for (const tf of loadOrder) {
      if (!BINANCE_TIMEFRAMES.includes(tf)) continue;
      
      try {
        this.backgroundLoadingStatus.set(tf, 'loading');
        await this.loadHistoricalForTimeframe(symbol, ccxtSymbol, tf);
        this.backgroundLoadingStatus.set(tf, 'done');
      } catch (error) {
        log.error(`后台加载 ${tf} 失败`, { error });
        this.backgroundLoadingStatus.set(tf, 'idle');
      }
      
      // 每个时间周期加载完成后，重新聚合 10m
      if (tf === '1m') {
        this.aggregate10mFromM1();
        const m10Buffer = this.priceBuffers.get('10m')!;
        await klineStorage.saveKlines(symbol, '10m', m10Buffer.toArray());
        log.info(`│ ✅ 10m: ${m10Buffer.length} bars aggregated from 1m`);
      }
    }
    
    log.info('┌─────────────────────────────────────────');
    log.info('│ ✅ Phase 2 Complete - All History Loaded!');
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
    
    // 更新 buffer
    buffer.clear();
    allKlines.forEach(c => buffer.push(c));
    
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
   * 分页加载历史 K 线数据 (Binance 单次最多 1500 条)
   */
  private async fetchHistoricalKlinesPaginated(
    ccxtSymbol: string,
    tf: Timeframe,
    targetBars: number,
    endTime?: number
  ): Promise<Candle[]> {
    const allCandles: Candle[] = [];
    const maxLimit = klineStorage.getBinanceMaxLimit();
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
   * 从 1m K线聚合生成 10m K线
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
   * 使用 tiagosiebler/binance WebsocketClient
   * 同时订阅 aggTrade 和多个 kline 流
   */
  connectWebSocket(symbol: string): void {
    // 先关闭现有连接
    this.cleanupWebSocket();
    
    this.currentSymbol = symbol;
    const lowerSymbol = symbol.toLowerCase();

    log.info('┌─────────────────────────────────────────');
    log.info('│ Connecting WebSocket Stream (tiagosiebler/binance)');
    log.info(`│ Symbol: ${symbol}`);
    log.info(`│ Binance Streams: @aggTrade, ${BINANCE_TIMEFRAMES.map(tf => `@kline_${tf}`).join(', ')}`);
    log.info('│ Aggregated: 10m (from 1m)');
    log.info('└─────────────────────────────────────────');

    // 重置所有 CVD 状态
    this.resetAllCVD();

    // 创建 WebSocket 客户端 - 自动心跳和重连
    this.wsClient = new WebsocketClient({
      beautify: false,  // 不美化数据，保持原始格式
    });

    // 提高事件监听器上限，避免警告
    (this.wsClient as any).setMaxListeners?.(50);
    
    // 设置事件监听
    this.wsClient.on('open', (data) => {
      log.info(`🟢 WebSocket opened: ${data.wsKey}`);
      this.isConnected = true;
    });

    // 使用 message 事件 (原始数据)，因为 beautify: false 时 formattedMessage 不会触发
    this.wsClient.on('message', (data: any) => {
      // 每 1000 条消息输出一次调试日志
      this.messageCount++;
      if (this.messageCount % 1000 === 0) {
        log.info(`📡 WS Messages received: ${this.messageCount}`);
      }
      this.handleWsData(data);
    });

    // @ts-ignore - binance library type issue
    this.wsClient.on('error', (data: any) => {
      log.error('WebSocket error', { wsKey: data.wsKey, error: data.error?.message });
    });

    this.wsClient.on('reconnecting', (data) => {
      log.warn(`WebSocket reconnecting: ${data.wsKey}`);
      this.isConnected = false;
    });

    this.wsClient.on('reconnected', (data) => {
      log.info(`🟢 WebSocket reconnected: ${data.wsKey}`);
      this.isConnected = true;
    });

    this.wsClient.on('close', (data) => {
      log.warn(`WebSocket closed: ${data.wsKey}`);
      this.isConnected = false;
    });

    // 订阅 USD-M Futures 流
    // aggTrade 流
    this.wsClient.subscribeAggregateTrades(symbol, 'usdm');
    
    // kline 流 - 只订阅 Binance 原生支持的周期
    for (const tf of BINANCE_TIMEFRAMES) {
      // Binance 原生周期 (1m, 5m, 15m, 30m) 都是有效的 KlineInterval
      this.wsClient.subscribeKlines(symbol, tf as '1m' | '5m' | '15m' | '30m', 'usdm');
    }

    this.isConnected = true;

    log.info('┌─────────────────────────────────────────');
    log.info('│ 🟢 WebSocket Subscriptions Initiated!');
    log.info(`│ Subscribed: ${symbol}@aggTrade (usdm)`);
    for (const tf of BINANCE_TIMEFRAMES) {
      log.info(`│ Subscribed: ${symbol}@kline_${tf} (usdm)`);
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
   * 处理 WebSocket 数据
   * 重要: 验证消息的 symbol 是否匹配当前实例
   */
  private handleWsData(data: any): void {
    try {
      // 检查消息中的 symbol 是否匹配当前实例
      const messageSymbol = data.s?.toUpperCase();
      if (messageSymbol && messageSymbol !== this.currentSymbol) {
        // 不是当前实例的 symbol，忽略
        return;
      }
      
      if (data.e === 'aggTrade') {
        this.handleAggTrade(data as AggTrade);
      } else if (data.e === 'kline') {
        this.handleKline(data as KlineEvent);
      }
    } catch (error) {
      log.error('Failed to process WebSocket data', { error });
    }
  }

  // ============================================================
  // CVD 核心算法 - 多周期独立累加
  // ============================================================

  /**
   * 处理 aggTrade 消息 - 多周期 CVD 计算
   * 
   * CVD 公式: volume * (isBuyerMaker ? -1 : 1)
   * 
   * 关键: 同时维护多个独立的 CVD 累加器 (1m, 5m, 15m, 30m)
   */
  private handleAggTrade(trade: AggTrade): void {
    const volume = parseFloat(trade.q);
    const tradeTimeMs = trade.T;

    // CVD Delta: isBuyerMaker ? -volume : +volume
    const delta = trade.m ? -volume : volume;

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

    // 保存 CVD 到 Redis
    this.saveCVDToRedis(tf);

    // 重置当前周期 CVD
    state.currentPeriodCVD = 0;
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
   * 从 Redis 加载 CVD 数据
   */
  private async loadCVDFromRedis(symbol: string): Promise<void> {
    log.info('┌─────────────────────────────────────────');
    log.info('│ Loading CVD from Redis Cache...');

    for (const tf of SUPPORTED_TIMEFRAMES) {
      try {
        const cvdBars = await redisService.loadCVD(symbol, tf);
        if (cvdBars && cvdBars.length > 0) {
          const buffer = this.cvdBuffers.get(tf)!;
          buffer.clear();
          cvdBars.forEach(bar => buffer.push(bar));
          
          // 恢复累计 CVD 状态
          const lastBar = cvdBars[cvdBars.length - 1];
          const state = this.cvdStates.get(tf)!;
          state.cumulativeCVD = lastBar.cumulative;
          state.periodTimestamp = lastBar.time;
          
          log.info(`│ ✅ ${tf}: ${cvdBars.length} CVD bars loaded (cumulative: ${lastBar.cumulative.toFixed(2)})`);
        } else {
          log.info(`│ ⚠️ ${tf}: No CVD cache found`);
        }
      } catch (error) {
        log.warn(`│ ❌ ${tf}: Failed to load CVD from Redis`);
      }
    }
    log.info('└─────────────────────────────────────────');
  }

  /**
   * 处理 kline 消息 - 根据 interval 更新对应的 Buffer
   * 同时实时更新 10m K线 (从 1m 聚合)
   */
  private handleKline(klineEvent: KlineEvent): void {
    const k = klineEvent.k;
    const tf = k.i as Timeframe;

    // 检查是否是 Binance 原生支持的时间帧
    if (!BINANCE_TIMEFRAMES.includes(tf)) {
      return;
    }

    const candle: Candle = {
      time: Math.floor(k.t / 1000),
      open: parseFloat(k.o),
      high: parseFloat(k.h),
      low: parseFloat(k.l),
      close: parseFloat(k.c),
      volume: parseFloat(k.v),
    };

    // 更新当前 K 线
    this.currentKlines.set(tf, candle);

    // 如果是 1m K线，同时更新 10m K线
    if (tf === '1m') {
      this.update10mFromM1(candle, k.x);
    }

    // 更新 priceBuffer
    const buffer = this.priceBuffers.get(tf)!;
    const lastCandle = buffer.peekBack();
    if (lastCandle && lastCandle.time === candle.time) {
      buffer.pop();
    }
    buffer.push(candle);

    // 保持缓冲区长度限制
    if (buffer.length > BUFFER_MAX_LENGTH) {
      buffer.shift();
    }

    // K 线完结时输出日志 (使用 debug 减少频率)
    if (k.x) {
      log.debug(
        `🕯️ Kline [${tf}] Closed | ` +
        `Time: ${new Date(candle.time * 1000).toLocaleTimeString()} | ` +
        `O: ${candle.open} H: ${candle.high} L: ${candle.low} C: ${candle.close} | ` +
        `Vol: ${candle.volume.toFixed(2)}`
      );
    }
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

      // Step 1.5: 从 Redis 加载缓存的 CVD 数据
      await this.loadCVDFromRedis(symbol);

      // Step 2: 连接 WebSocket
      this.connectWebSocket(symbol);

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
    // 关闭 binance WebSocket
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
