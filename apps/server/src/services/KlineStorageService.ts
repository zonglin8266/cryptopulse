/**
 * KlineStorageService - K线数据文件持久化服务
 * 
 * 功能:
 * 1. 将 K 线数据持久化到 JSON 文件
 * 2. 启动时从文件加载历史数据
 * 3. 支持增量更新（只追加新数据）
 * 4. 默认保存三个月数据
 * 
 * 数据目录: apps/server/data/klines/
 * 文件格式: {symbol}_{timeframe}.json
 */

import fs from 'fs/promises';
import path from 'path';
import { log } from '../utils/logger.js';
import type { Candle } from '../types/index.js';
import type { Timeframe } from '../config/index.js';

// 数据存储目录
const DATA_DIR = path.join(process.cwd(), 'data', 'klines');

// 三个月数据量配置 (按时间周期)
// 90天 * 24小时 * 60分钟 = 129600 分钟
const THREE_MONTHS_BARS: Record<Timeframe, number> = {
  '1m': 129600,   // 90 * 24 * 60 = 129,600
  '5m': 25920,    // 90 * 24 * 12 = 25,920
  '10m': 12960,   // 90 * 24 * 6 = 12,960
  '15m': 8640,    // 90 * 24 * 4 = 8,640
  '30m': 4320,    // 90 * 24 * 2 = 4,320
};

// Binance API 单次最大请求条数
const BINANCE_MAX_LIMIT = 1500;

export class KlineStorageService {
  private static instance: KlineStorageService;

  private constructor() {}

  static getInstance(): KlineStorageService {
    if (!KlineStorageService.instance) {
      KlineStorageService.instance = new KlineStorageService();
    }
    return KlineStorageService.instance;
  }

  /**
   * 初始化存储目录
   */
  async init(): Promise<void> {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      log.info(`📁 KlineStorage initialized: ${DATA_DIR}`);
    } catch (error) {
      log.error('Failed to create klines directory', { error });
    }
  }

  /**
   * 获取文件路径
   */
  private getFilePath(symbol: string, timeframe: Timeframe): string {
    return path.join(DATA_DIR, `${symbol}_${timeframe}.json`);
  }

  /**
   * 从文件加载 K 线数据
   */
  async loadKlines(symbol: string, timeframe: Timeframe): Promise<Candle[] | null> {
    const filePath = this.getFilePath(symbol, timeframe);
    
    try {
      const data = await fs.readFile(filePath, 'utf-8');
      const klines = JSON.parse(data) as Candle[];
      log.info(`📥 Loaded ${klines.length} klines from file: ${symbol} ${timeframe}`);
      return klines;
    } catch (error: any) {
      if (error.code === 'ENOENT') {
        log.info(`📥 No cached klines file: ${symbol} ${timeframe}`);
        return null;
      }
      log.error(`Failed to load klines from file: ${symbol} ${timeframe}`, { error });
      return null;
    }
  }

  /**
   * 保存 K 线数据到文件
   */
  async saveKlines(symbol: string, timeframe: Timeframe, klines: Candle[]): Promise<void> {
    const filePath = this.getFilePath(symbol, timeframe);
    const maxBars = THREE_MONTHS_BARS[timeframe];

    try {
      // 只保留最近三个月的数据
      const trimmedKlines = klines.slice(-maxBars);
      
      await fs.writeFile(filePath, JSON.stringify(trimmedKlines), 'utf-8');
      log.info(`💾 Saved ${trimmedKlines.length} klines to file: ${symbol} ${timeframe}`);
    } catch (error) {
      log.error(`Failed to save klines to file: ${symbol} ${timeframe}`, { error });
    }
  }

  /**
   * 追加新的 K 线数据（增量更新）
   */
  async appendKlines(symbol: string, timeframe: Timeframe, newKlines: Candle[]): Promise<void> {
    if (newKlines.length === 0) return;

    const existingKlines = await this.loadKlines(symbol, timeframe) || [];
    const lastTime = existingKlines.length > 0 
      ? existingKlines[existingKlines.length - 1].time 
      : 0;

    // 只追加新的 K 线
    const appendKlines = newKlines.filter(k => k.time > lastTime);
    
    if (appendKlines.length === 0) {
      return;
    }

    const mergedKlines = [...existingKlines, ...appendKlines];
    await this.saveKlines(symbol, timeframe, mergedKlines);
    
    log.info(`📝 Appended ${appendKlines.length} new klines: ${symbol} ${timeframe}`);
  }

  /**
   * 获取需要加载的历史数据条数
   * 返回缺少的条数和起始时间
   */
  getMissingBarsInfo(
    existingKlines: Candle[] | null,
    timeframe: Timeframe
  ): { missingBars: number; startTime: number | undefined } {
    const targetBars = THREE_MONTHS_BARS[timeframe];
    const existingCount = existingKlines?.length || 0;
    
    if (existingCount >= targetBars) {
      return { missingBars: 0, startTime: undefined };
    }

    // 计算缺少的条数
    const missingBars = targetBars - existingCount;
    
    // 计算起始时间（从最早数据往前推）
    let startTime: number | undefined;
    if (existingKlines && existingKlines.length > 0) {
      // 从现有最早数据往前加载
      const earliestTime = existingKlines[0].time * 1000; // 转为毫秒
      const timeframeMs = this.getTimeframeMs(timeframe);
      startTime = earliestTime - (missingBars * timeframeMs);
    }

    return { missingBars, startTime };
  }

  /**
   * 获取时间周期的毫秒数
   */
  private getTimeframeMs(timeframe: Timeframe): number {
    const map: Record<Timeframe, number> = {
      '1m': 60 * 1000,
      '5m': 5 * 60 * 1000,
      '10m': 10 * 60 * 1000,
      '15m': 15 * 60 * 1000,
      '30m': 30 * 60 * 1000,
    };
    return map[timeframe];
  }

  /**
   * 获取三个月数据量配置
   */
  getTargetBars(timeframe: Timeframe): number {
    return THREE_MONTHS_BARS[timeframe];
  }

  /**
   * 获取 Binance API 单次最大请求条数
   */
  getBinanceMaxLimit(): number {
    return BINANCE_MAX_LIMIT;
  }

  /**
   * 获取存储统计信息
   */
  async getStats(): Promise<Record<string, { count: number; sizeKB: number }>> {
    const stats: Record<string, { count: number; sizeKB: number }> = {};

    try {
      const files = await fs.readdir(DATA_DIR);
      
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        
        const filePath = path.join(DATA_DIR, file);
        const stat = await fs.stat(filePath);
        const content = await fs.readFile(filePath, 'utf-8');
        const klines = JSON.parse(content) as Candle[];
        
        const key = file.replace('.json', '');
        stats[key] = {
          count: klines.length,
          sizeKB: Math.round(stat.size / 1024),
        };
      }
    } catch (error) {
      log.error('Failed to get storage stats', { error });
    }

    return stats;
  }

  /**
   * 清除指定数据
   */
  async clearKlines(symbol: string, timeframe: Timeframe): Promise<void> {
    const filePath = this.getFilePath(symbol, timeframe);
    
    try {
      await fs.unlink(filePath);
      log.info(`🗑️ Deleted klines file: ${symbol} ${timeframe}`);
    } catch (error: any) {
      if (error.code !== 'ENOENT') {
        log.error(`Failed to delete klines file: ${symbol} ${timeframe}`, { error });
      }
    }
  }
}

// 导出单例
export const klineStorage = KlineStorageService.getInstance();
