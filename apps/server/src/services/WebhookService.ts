/**
 * WebhookService - 信号 Webhook 推送服务
 * 
 * 功能:
 * - 支持配置多个 Webhook 地址
 * - 信号产生时自动推送
 * - 推送格式符合用户要求
 */

import { log } from '../utils/logger.js';
import * as fs from 'fs';
import * as path from 'path';

// 金额策略类型
export type BettingMode = 'flat' | 'win_ladder' | 'loss_ladder';

// Webhook 过滤配置
interface WebhookFilters {
  aiApprovedOnly: boolean;      // 只推送 AI 同意的信号
  btcEnabled: boolean;          // 推送 BTC 信号
  ethEnabled: boolean;          // 推送 ETH 信号
  minWinRate: number;           // 最低历史胜率 (%)
}

// Webhook 配置
interface WebhookConfig {
  urls: string[];
  enabled: boolean;
  timeout: number; // 超时时间 (ms)
  filters: WebhookFilters;
  defaultAmount: string;        // 兼容旧版字段，作为基础默认值
  // 金额策略相关
  bettingMode: BettingMode;     // 平投 / 浮盈加仓 / 浮亏加仓
  baseAmount: string;           // 基础金额
  winAmounts: [string, string, string];   // 1/2/3 连胜金额
  lossAmounts: [string, string, string];  // 1/2/3 连败金额
  currentStreak: number;        // >0 连胜，<0 连败，0 无连续
}

// 信号推送数据格式
export interface WebhookSignalPayload {
  类型: '信号';
  币种: string;
  方向: '上涨' | '下跌';
  时长: string;
  金额: string;
  开始时间: string;
  策略: string;
  AI建议: '同意' | '反对';
  历史胜率: string;
}

// 结果推送数据格式
export interface WebhookResultPayload {
  类型: '结果';
  结果: '成功' | '失败';
  入场时间: string;
  入场价: string;
  结算价: string;
  盈亏点数: string;
  策略: string;
  AI总结: string;
  今日统计: string;
}

// 统一类型
export type WebhookPayload = WebhookSignalPayload | WebhookResultPayload;

// 默认过滤配置
const DEFAULT_FILTERS: WebhookFilters = {
  aiApprovedOnly: true,   // 默认只推送 AI 同意的
  btcEnabled: true,       // 默认推送 BTC
  ethEnabled: true,       // 默认推送 ETH
  minWinRate: 0,          // 默认不限制胜率
};

// 默认配置
const DEFAULT_CONFIG: WebhookConfig = {
  urls: [],
  enabled: true,
  timeout: 5000,
  filters: { ...DEFAULT_FILTERS },
  defaultAmount: '3',           // 兼容旧版本
  bettingMode: 'flat',          // 默认平投
  baseAmount: '3',              // 默认基础金额 3
  winAmounts: ['3', '3', '3'],  // 默认阶梯同基础
  lossAmounts: ['3', '3', '3'],
  currentStreak: 0,
};

export class WebhookService {
  private static instance: WebhookService;
  private config: WebhookConfig;
  private readonly CONFIG_PATH: string;
  private pushCount = 0;
  private successCount = 0;
  private failCount = 0;

  private constructor() {
    this.CONFIG_PATH = path.join(process.cwd(), 'data', 'webhook-config.json');
    this.config = this.loadConfig();
    
    log.info('┌─────────────────────────────────────────');
    log.info('│ 📡 WebhookService Initialized');
    log.info(`│ URLs: ${this.config.urls.length} configured`);
    log.info(`│ Enabled: ${this.config.enabled ? '✅' : '❌'}`);
    log.info('└─────────────────────────────────────────');
  }

  static getInstance(): WebhookService {
    if (!WebhookService.instance) {
      WebhookService.instance = new WebhookService();
    }
    return WebhookService.instance;
  }

  // 加载配置
  private loadConfig(): WebhookConfig {
    try {
      if (fs.existsSync(this.CONFIG_PATH)) {
        const data = fs.readFileSync(this.CONFIG_PATH, 'utf-8');
        const parsed = JSON.parse(data);
        // 确保 filters 存在并合并默认值
        return { 
          ...DEFAULT_CONFIG, 
          ...parsed,
          filters: { ...DEFAULT_FILTERS, ...(parsed.filters || {}) },
        };
      }
    } catch (error) {
      log.warn('Failed to load webhook config, using defaults');
    }
    return { ...DEFAULT_CONFIG };
  }

  // 保存配置
  private saveConfig(): void {
    try {
      const dir = path.dirname(this.CONFIG_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.CONFIG_PATH, JSON.stringify(this.config, null, 2));
      log.info('│ 💾 Webhook config saved');
    } catch (error) {
      log.error('Failed to save webhook config', { error });
    }
  }

  // 获取配置
  getConfig(): WebhookConfig {
    return { ...this.config };
  }

  // 更新配置
  updateConfig(newConfig: Partial<WebhookConfig>): WebhookConfig {
    this.config = { ...this.config, ...newConfig };
    this.saveConfig();
    return this.getConfig();
  }

  // 添加 Webhook URL
  addUrl(url: string): boolean {
    if (!url || this.config.urls.includes(url)) {
      return false;
    }
    this.config.urls.push(url);
    this.saveConfig();
    log.info(`│ ➕ Webhook URL added: ${url.substring(0, 50)}...`);
    return true;
  }

  // 移除 Webhook URL
  removeUrl(url: string): boolean {
    const index = this.config.urls.indexOf(url);
    if (index === -1) {
      return false;
    }
    this.config.urls.splice(index, 1);
    this.saveConfig();
    log.info(`│ ➖ Webhook URL removed: ${url.substring(0, 50)}...`);
    return true;
  }

  // 设置所有 URLs
  setUrls(urls: string[]): void {
    this.config.urls = urls.filter(u => u && u.trim());
    this.saveConfig();
    log.info(`│ 📝 Webhook URLs updated: ${this.config.urls.length} URLs`);
  }

  // 启用/禁用
  setEnabled(enabled: boolean): void {
    this.config.enabled = enabled;
    this.saveConfig();
    log.info(`│ ${enabled ? '✅' : '❌'} Webhook ${enabled ? 'enabled' : 'disabled'}`);
  }

  // 更新过滤配置
  updateFilters(filters: Partial<WebhookFilters>): WebhookFilters {
    this.config.filters = { ...this.config.filters, ...filters };
    this.saveConfig();
    log.info(`│ 🔧 Webhook filters updated`);
    return this.config.filters;
  }

  // 获取过滤配置
  getFilters(): WebhookFilters {
    return { ...this.config.filters };
  }

  // 计算下一笔应使用的金额
  private getNextAmount(): string {
    const mode = this.config.bettingMode || 'flat';
    const base = this.config.baseAmount || this.config.defaultAmount || '3';
    const s = this.config.currentStreak || 0;

    if (mode === 'flat') return base;

    if (mode === 'win_ladder') {
      if (s <= 0) return base; // 没有连胜
      const level = Math.min(s, 3) - 1; // 0 / 1 / 2
      const arr = this.config.winAmounts || [base, base, base];
      return arr[level] || base;
    }

    if (mode === 'loss_ladder') {
      if (s >= 0) return base; // 没有连败
      const level = Math.min(-s, 3) - 1; // 0 / 1 / 2
      const arr = this.config.lossAmounts || [base, base, base];
      return arr[level] || base;
    }

    return base;
  }

  // 根据结果更新连胜/连败
  private updateStreak(result: 'WIN' | 'LOSS'): void {
    const mode = this.config.bettingMode || 'flat';
    let s = this.config.currentStreak || 0;

    if (mode === 'win_ladder') {
      if (result === 'WIN') {
        s = s > 0 ? s + 1 : 1;
      } else {
        s = 0;
      }
    } else if (mode === 'loss_ladder') {
      if (result === 'LOSS') {
        s = s < 0 ? s - 1 : -1;
      } else {
        s = 0;
      }
    } else {
      s = 0;
    }

    this.config.currentStreak = s;
    this.saveConfig();
  }

  // 检查信号是否应该被推送
  shouldPush(params: {
    symbol: string;
    aiApproved: boolean;
    historicalWinRate: number;
  }): { should: boolean; reason?: string } {
    const { filters } = this.config;
    
    // 检查 AI 同意
    if (filters.aiApprovedOnly && !params.aiApproved) {
      return { should: false, reason: 'AI 未同意' };
    }
    
    // 检查币种
    if (params.symbol === 'BTCUSDT' && !filters.btcEnabled) {
      return { should: false, reason: 'BTC 信号已禁用' };
    }
    if (params.symbol === 'ETHUSDT' && !filters.ethEnabled) {
      return { should: false, reason: 'ETH 信号已禁用' };
    }
    
    // 检查胜率
    if (filters.minWinRate > 0 && params.historicalWinRate < filters.minWinRate) {
      return { should: false, reason: `胜率 ${params.historicalWinRate}% < ${filters.minWinRate}%` };
    }
    
    return { should: true };
  }

  // 推送信号
  async pushSignal(payload: WebhookPayload): Promise<{ success: number; failed: number }> {
    if (!this.config.enabled || this.config.urls.length === 0) {
      return { success: 0, failed: 0 };
    }

    this.pushCount++;
    let success = 0;
    let failed = 0;

    const promises = this.config.urls.map(async (url) => {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), this.config.timeout);

        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        if (response.ok) {
          success++;
          this.successCount++;
          log.debug(`│ ✅ Webhook sent to ${url.substring(0, 30)}...`);
        } else {
          failed++;
          this.failCount++;
          log.warn(`│ ⚠️ Webhook failed (${response.status}): ${url.substring(0, 30)}...`);
        }
      } catch (error: any) {
        failed++;
        this.failCount++;
        log.warn(`│ ❌ Webhook error: ${error.message || 'Unknown'} - ${url.substring(0, 30)}...`);
      }
    });

    await Promise.allSettled(promises);

    if (success > 0 || failed > 0) {
      const payloadType = payload.类型;
      if (payloadType === '信号') {
        const p = payload as WebhookSignalPayload;
        log.info(
          `📡 Webhook Signal | ` +
          `${p.币种} ${p.方向} ${p.时长} | ` +
          `AI: ${p.AI建议} | ` +
          `Success: ${success}/${this.config.urls.length}`
        );
      } else {
        const p = payload as WebhookResultPayload;
        log.info(
          `📡 Webhook Result | ` +
          `${p.结果} | ` +
          `${p.今日统计} | ` +
          `Success: ${success}/${this.config.urls.length}`
        );
      }
    }

    return { success, failed };
  }

  // 从信号数据构建 Payload
  buildSignalPayload(params: {
    symbol: string;
    direction: 'CALL' | 'PUT';
    duration: string;
    amount?: string;
    timestamp: number;
    strategy: string;
    aiApproved: boolean;
    historicalWinRate: number;
  }): WebhookSignalPayload {
    return {
      类型: '信号',
      币种: params.symbol,
      方向: params.direction === 'CALL' ? '上涨' : '下跌',
      时长: params.duration,
      金额: params.amount || this.getNextAmount(),
      // 使用统一的中国时间（秒级时间戳，方便下游自行转换）
      开始时间: String(Math.floor(params.timestamp / 1000)),
      策略: params.strategy,
      AI建议: params.aiApproved ? '同意' : '反对',
      历史胜率: `${params.historicalWinRate}%`,
    };
  }

  // 格式化时间为 年月日时分秒（固定使用中国时区 Asia/Shanghai）
  private formatTimestamp(timestamp: number): string {
    const date = new Date(timestamp);
    const formatter = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

    const parts = formatter.formatToParts(date);
    const get = (type: string) => parts.find(p => p.type === type)?.value || '';

    const year = get('year');
    const month = get('month');
    const day = get('day');
    const hour = get('hour');
    const minute = get('minute');
    const second = get('second');

    return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
  }

  // 从结果数据构建 Payload
  buildResultPayload(params: {
    result: 'WIN' | 'LOSS';
    entryTimestamp: number;
    entryPrice: number;
    exitPrice: number;
    strategy: string;
    aiSummary: string;
    todayStats: { wins: number; losses: number };
  }): WebhookResultPayload {
    // 先更新连胜/连亏状态
    this.updateStreak(params.result);

    const pnl = params.exitPrice - params.entryPrice;
    const pnlStr = pnl >= 0 ? `+${pnl.toFixed(2)}` : pnl.toFixed(2);
    const totalToday = params.todayStats.wins + params.todayStats.losses;
    const winRate = totalToday > 0 
      ? Math.round((params.todayStats.wins / totalToday) * 100) 
      : 0;
    
    return {
      类型: '结果',
      结果: params.result === 'WIN' ? '成功' : '失败',
      入场时间: this.formatTimestamp(params.entryTimestamp),
      入场价: params.entryPrice.toFixed(2),
      结算价: params.exitPrice.toFixed(2),
      盈亏点数: pnlStr,
      策略: params.strategy,
      AI总结: params.aiSummary || '暂无总结',
      今日统计: `${params.todayStats.wins}胜${params.todayStats.losses}负 (${winRate}%)`,
    };
  }

  // 兼容旧版本的 buildPayload 方法
  buildPayload(params: {
    symbol: string;
    direction: 'CALL' | 'PUT';
    duration: string;
    amount?: string;
    timestamp: number;
    strategy: string;
    aiApproved: boolean;
    historicalWinRate: number;
  }): WebhookSignalPayload {
    return this.buildSignalPayload(params);
  }

  // 获取统计
  getStats() {
    return {
      urlCount: this.config.urls.length,
      enabled: this.config.enabled,
      pushCount: this.pushCount,
      successCount: this.successCount,
      failCount: this.failCount,
    };
  }

  // 测试推送
  async testPush(url?: string): Promise<{ success: boolean; error?: string }> {
    const testPayload: WebhookSignalPayload = {
      类型: '信号',
      币种: 'BTCUSDT',
      方向: '上涨',
      时长: '10m',
      金额: this.getNextAmount(),
      开始时间: String(Math.floor(Date.now() / 1000)),
      策略: 'test_strategy',
      AI建议: '同意',
      历史胜率: '65%',
    };

    const targetUrl = url || this.config.urls[0];
    if (!targetUrl) {
      return { success: false, error: 'No webhook URL configured' };
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.config.timeout);

      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(testPayload),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        return { success: true };
      } else {
        return { success: false, error: `HTTP ${response.status}` };
      }
    } catch (error: any) {
      return { success: false, error: error.message || 'Unknown error' };
    }
  }
}

// 导出单例
export const webhookService = WebhookService.getInstance();
