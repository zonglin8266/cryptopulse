/**
 * RedisService - 数据持久化服务
 * 
 * 功能:
 * 1. 缓存历史 K 线数据（服务重启后快速恢复）
 * 2. 存储信号历史
 * 3. 存储 CVD 数据
 */

import { createClient, RedisClientType } from 'redis';
import { config } from '../config/index.js';
import { log } from '../utils/logger.js';
import type { Candle, CVDBar, Signal } from '../types/index.js';

// Redis Key 前缀
const KEY_PREFIX = config.redis.keyPrefix;
const KEYS = {
  KLINES: (symbol: string, tf: string) => `${KEY_PREFIX}klines:${symbol}:${tf}`,
  CVD: (symbol: string, tf: string) => `${KEY_PREFIX}cvd:${symbol}:${tf}`,
  SIGNALS: (symbol: string) => `${KEY_PREFIX}signals:${symbol}`,
  LAST_UPDATE: (symbol: string) => `${KEY_PREFIX}lastUpdate:${symbol}`,
};

// 数据过期时间
const TTL = {
  KLINES: 60 * 60 * 24,    // 24 小时
  CVD: 60 * 60 * 24,       // 24 小时
  SIGNALS: 60 * 60 * 24 * 7, // 7 天
};

export class RedisService {
  private client: RedisClientType | null = null;
  private isConnected = false;
  private static instance: RedisService;

  private constructor() {
    // 延迟初始化，在 connect() 时才创建客户端
  }

  private initClient() {
    if (this.client) return;
    
    this.client = createClient({
      url: config.redis.url,
    });

    this.client.on('error', (err) => {
      // 只输出一次错误，避免刷屏
      if (this.isConnected) {
        log.error('Redis Client Error', { error: err.message });
      }
      this.isConnected = false;
    });

    this.client.on('connect', () => {
      log.info('┌─────────────────────────────────────────');
      log.info('│ 🔴 Redis Connected');
      log.info(`│ URL: ${config.redis.url}`);
      log.info('└─────────────────────────────────────────');
      this.isConnected = true;
    });

    this.client.on('disconnect', () => {
      log.warn('Redis disconnected');
      this.isConnected = false;
    });
  }

  static getInstance(): RedisService {
    if (!RedisService.instance) {
      RedisService.instance = new RedisService();
    }
    return RedisService.instance;
  }

  /**
   * 连接 Redis (带超时)
   */
  async connect(): Promise<void> {
    if (this.isConnected) return;
    
    try {
      this.initClient();
      if (this.client) {
        // 设置 2 秒超时
        const connectPromise = this.client.connect();
        const timeoutPromise = new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('Redis connection timeout (2s)')), 2000);
        });
        
        await Promise.race([connectPromise, timeoutPromise]);
      }
    } catch (error: any) {
      log.warn('┌─────────────────────────────────────────');
      log.warn('│ ⚠️ Redis Connection Failed');
      log.warn(`│ Reason: ${error.message || 'Unknown'}`);
      log.warn('│ Running without Redis (data not persisted)');
      log.warn('└─────────────────────────────────────────');
      this.isConnected = false;
      // 断开并清除客户端
      if (this.client) {
        try {
          await this.client.disconnect().catch(() => {});
        } catch {}
        this.client = null;
      }
      // 不抛出异常，允许服务在没有 Redis 的情况下运行
    }
  }

  /**
   * 断开连接
   */
  async disconnect(): Promise<void> {
    if (!this.isConnected || !this.client) return;
    await this.client.quit();
    this.isConnected = false;
  }

  /**
   * 检查连接状态
   */
  getConnectionStatus(): boolean {
    return this.isConnected;
  }

  // ============================================================
  // K 线数据持久化
  // ============================================================

  /**
   * 保存 K 线数据
   */
  async saveKlines(symbol: string, timeframe: string, klines: Candle[]): Promise<void> {
    if (!this.isConnected || !this.client) return;

    const key = KEYS.KLINES(symbol, timeframe);
    const data = JSON.stringify(klines);

    try {
      await this.client.setEx(key, TTL.KLINES, data);
      await this.client.set(KEYS.LAST_UPDATE(symbol), Date.now().toString());
      log.debug(`Saved ${klines.length} klines to Redis`);
    } catch (error) {
      log.error('Failed to save klines to Redis', { error });
    }
  }

  /**
   * 加载 K 线数据
   */
  async loadKlines(symbol: string, timeframe: string): Promise<Candle[] | null> {
    if (!this.isConnected || !this.client) return null;

    const key = KEYS.KLINES(symbol, timeframe);

    try {
      const data = await this.client.get(key);
      if (!data) return null;

      const klines = JSON.parse(data) as Candle[];
      log.info(`Loaded ${klines.length} klines from Redis cache`);
      return klines;
    } catch (error) {
      log.error('Failed to load klines from Redis', { error });
      return null;
    }
  }

  /**
   * 追加单根 K 线
   */
  async appendKline(symbol: string, timeframe: string, kline: Candle): Promise<void> {
    if (!this.isConnected || !this.client) return;

    const key = KEYS.KLINES(symbol, timeframe);

    try {
      const data = await this.client.get(key);
      if (!data) return;

      const klines = JSON.parse(data) as Candle[];
      
      // 检查是否更新最后一根还是追加新的
      const lastKline = klines[klines.length - 1];
      if (lastKline && lastKline.time === kline.time) {
        klines[klines.length - 1] = kline;
      } else {
        klines.push(kline);
        // 保持最大长度 1000
        if (klines.length > 1000) {
          klines.shift();
        }
      }

      await this.client.setEx(key, TTL.KLINES, JSON.stringify(klines));
    } catch (error) {
      log.error('Failed to append kline to Redis', { error });
    }
  }

  // ============================================================
  // CVD 数据持久化
  // ============================================================

  /**
   * 保存 CVD 数据
   */
  async saveCVD(symbol: string, timeframe: string, cvdBars: CVDBar[]): Promise<void> {
    if (!this.isConnected || !this.client) return;

    const key = KEYS.CVD(symbol, timeframe);
    const data = JSON.stringify(cvdBars);

    try {
      await this.client.setEx(key, TTL.CVD, data);
      log.debug(`Saved ${cvdBars.length} CVD bars to Redis`);
    } catch (error) {
      log.error('Failed to save CVD to Redis', { error });
    }
  }

  /**
   * 加载 CVD 数据
   */
  async loadCVD(symbol: string, timeframe: string): Promise<CVDBar[] | null> {
    if (!this.isConnected || !this.client) return null;

    const key = KEYS.CVD(symbol, timeframe);

    try {
      const data = await this.client.get(key);
      if (!data) return null;

      const cvdBars = JSON.parse(data) as CVDBar[];
      log.info(`Loaded ${cvdBars.length} CVD bars from Redis cache`);
      return cvdBars;
    } catch (error) {
      log.error('Failed to load CVD from Redis', { error });
      return null;
    }
  }

  // ============================================================
  // 信号历史持久化
  // ============================================================

  /**
   * 保存信号
   */
  async saveSignal(symbol: string, signal: Signal): Promise<void> {
    if (!this.isConnected || !this.client) return;

    const key = KEYS.SIGNALS(symbol);

    try {
      // 使用 List 存储信号历史，最新的在前面
      await this.client.lPush(key, JSON.stringify(signal));
      // 只保留最近 1000 个信号
      await this.client.lTrim(key, 0, 999);
      await this.client.expire(key, TTL.SIGNALS);
      
      log.debug(`Saved signal to Redis: ${signal.type}`);
    } catch (error) {
      log.error('Failed to save signal to Redis', { error });
    }
  }

  /**
   * 加载最近的信号
   */
  async loadRecentSignals(symbol: string, count = 100): Promise<Signal[]> {
    if (!this.isConnected || !this.client) return [];

    const key = KEYS.SIGNALS(symbol);

    try {
      const data = await this.client.lRange(key, 0, count - 1);
      return data.map(item => JSON.parse(item) as Signal);
    } catch (error) {
      log.error('Failed to load signals from Redis', { error });
      return [];
    }
  }

  // ============================================================
  // 工具方法
  // ============================================================

  /**
   * 获取最后更新时间
   */
  async getLastUpdateTime(symbol: string): Promise<number | null> {
    if (!this.isConnected || !this.client) return null;

    try {
      const timestamp = await this.client.get(KEYS.LAST_UPDATE(symbol));
      return timestamp ? parseInt(timestamp) : null;
    } catch (error) {
      return null;
    }
  }

  /**
   * 清除符号的所有缓存
   */
  async clearSymbolCache(symbol: string, timeframe: string): Promise<void> {
    if (!this.isConnected || !this.client) return;

    try {
      await this.client.del([
        KEYS.KLINES(symbol, timeframe),
        KEYS.CVD(symbol, timeframe),
        KEYS.SIGNALS(symbol),
        KEYS.LAST_UPDATE(symbol),
      ]);
      log.info(`Cleared cache for ${symbol}`);
    } catch (error) {
      log.error('Failed to clear cache', { error });
    }
  }

  /**
   * 获取缓存统计
   * 注意: 不使用 KEYS 命令，因为它在生产环境中会阻塞 Redis
   */
  async getStats(): Promise<{
    connected: boolean;
    keys: number;
  }> {
    if (!this.isConnected || !this.client) {
      return { connected: false, keys: 0 };
    }

    try {
      // 使用 DBSIZE 代替 KEYS，O(1) 复杂度
      const dbSize = await this.client.dbSize();
      return { connected: true, keys: dbSize };
    } catch (error) {
      return { connected: false, keys: 0 };
    }
  }

  // ============================================================
  // 冷却状态持久化 (防止服务器重启后冷却失效)
  // ============================================================

  /**
   * 保存全局冷却时间
   */
  async saveGlobalCooldown(timestamp: number): Promise<void> {
    if (!this.isConnected || !this.client) return;

    try {
      await this.client.set(`${KEY_PREFIX}cooldown:global`, timestamp.toString());
      // 设置 30 分钟过期
      await this.client.expire(`${KEY_PREFIX}cooldown:global`, 1800);
    } catch (error) {
      // 忽略错误，不影响主流程
    }
  }

  /**
   * 加载全局冷却时间
   */
  async loadGlobalCooldown(): Promise<number> {
    if (!this.isConnected || !this.client) return 0;

    try {
      const data = await this.client.get(`${KEY_PREFIX}cooldown:global`);
      return data ? parseInt(data) : 0;
    } catch (error) {
      return 0;
    }
  }

  /**
   * 保存币种冷却状态
   */
  async saveSymbolCooldown(symbol: string, lastSignalTime: number, strategyTimes: Map<string, number>): Promise<void> {
    if (!this.isConnected || !this.client) return;

    try {
      const data = {
        lastSignalTime,
        strategyTimes: Object.fromEntries(strategyTimes),
      };
      await this.client.set(`${KEY_PREFIX}cooldown:symbol:${symbol}`, JSON.stringify(data));
      await this.client.expire(`${KEY_PREFIX}cooldown:symbol:${symbol}`, 1800);
    } catch (error) {
      // 忽略错误
    }
  }

  /**
   * 加载币种冷却状态
   */
  async loadSymbolCooldown(symbol: string): Promise<{ lastSignalTime: number; strategyTimes: Map<string, number> }> {
    if (!this.isConnected || !this.client) {
      return { lastSignalTime: 0, strategyTimes: new Map() };
    }

    try {
      const raw = await this.client.get(`${KEY_PREFIX}cooldown:symbol:${symbol}`);
      if (!raw) return { lastSignalTime: 0, strategyTimes: new Map() };

      const data = JSON.parse(raw);
      return {
        lastSignalTime: data.lastSignalTime || 0,
        strategyTimes: new Map(Object.entries(data.strategyTimes || {})),
      };
    } catch (error) {
      return { lastSignalTime: 0, strategyTimes: new Map() };
    }
  }
}

// 导出单例
export const redisService = RedisService.getInstance();
