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

// 单个 Webhook URL 配置
export interface WebhookUrlConfig {
  url: string;                  // Webhook URL
  signalEnabled: boolean;       // 是否推送信号
  resultEnabled: boolean;       // 是否推送结果
  // 时长过滤 (每个 URL 独立控制)
  duration5mEnabled?: boolean;  // 推送 5分钟信号 (默认 true)
  duration10mEnabled?: boolean; // 推送 10分钟信号 (默认 true)
  duration30mEnabled?: boolean; // 推送 30分钟信号 (默认 true)
}

// Webhook 过滤配置
interface WebhookFilters {
  aiApprovedOnly: boolean;      // 只推送 AI 同意的信号
  btcEnabled: boolean;          // 推送 BTC 信号
  ethEnabled: boolean;          // 推送 ETH 信号
  minWinRate: number;           // 最低历史胜率 (%)
  // 时长过滤
  duration5mEnabled: boolean;   // 推送 5分钟信号
  duration10mEnabled: boolean;  // 推送 10分钟信号
  duration30mEnabled: boolean;  // 推送 30分钟信号
}

// Webhook 配置
interface WebhookConfig {
  urls: string[];               // 兼容旧版本
  urlConfigs: WebhookUrlConfig[]; // 新版: 每个 URL 的独立配置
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
  operatorRiskOverride?: boolean; // 明确允许运营覆盖风险护栏
  // 结果通知配置
  resultNotificationEnabled: boolean;  // 是否启用结果通知
  resultTemplate: string;       // 结果通知模板 (JSON 字符串)
}

export interface WebhookRiskControlStatus {
  safe: boolean;
  operatorOverride: boolean;
  liveSignalPushBlocked: boolean;
  warnings: string[];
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
  信号价?: string;        // 行权价 (追踪时刻可成交价), 供下游滑点审计
  推送时间戳ms?: string;   // 构建 payload 时刻, 供下游测推送延迟
  策略ID?: string;         // 机器可读 id, 不经 simplify; recorder 按此分账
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
  minWinRate: 60,         // 与 ACTIVE_CORE 前向胜率地板一致
  // 默认推送所有时长
  duration5mEnabled: true,
  duration10mEnabled: true,
  duration30mEnabled: true,
};

/**
 * 简化策略名称 - 移除因子参数
 * 例如: "[mining_123] BB上轨(0) + ADX强趋势(30)" -> "BB上轨 + ADX强趋势"
 * 例如: "BB下轨(0) + 放量(2.5)" -> "BB下轨 + 放量"
 */
function simplifyStrategyName(name: string): string {
  if (!name || name === 'unknown') return name;
  
  // 移除开头的 [策略ID] 前缀
  let simplified = name.replace(/^\[[^\]]+\]\s*/, '');
  
  // 移除每个因子名称后面的 (参数) 部分
  // 匹配: 中文字符+可选数字/百分号 + (任意参数)
  simplified = simplified.replace(/\([^)]*\)/g, '');
  
  // 清理多余空格
  simplified = simplified.replace(/\s+/g, ' ').trim();
  
  return simplified || name;
}

// 默认结果通知模板
const DEFAULT_RESULT_TEMPLATE = JSON.stringify({
  '类型': '结果',
  '结果': '{{result}}',
  '入场时间': '{{entryTime}}',
  '入场价': '{{entryPrice}}',
  '结算价': '{{exitPrice}}',
  '盈亏点数': '{{pnl}}',
  '策略': '{{strategy}}',
  'AI总结': '{{aiSummary}}',
  '今日统计': '{{todayStats}}',
}, null, 2);

// 默认配置
const DEFAULT_CONFIG: WebhookConfig = {
  urls: [],
  urlConfigs: [],               // 新版: 每个 URL 的独立配置
  enabled: true,
  timeout: 5000,
  filters: { ...DEFAULT_FILTERS },
  defaultAmount: '3',           // 兼容旧版本
  bettingMode: 'flat',          // 默认平投
  baseAmount: '3',              // 默认基础金额 3
  winAmounts: ['3', '3', '3'],  // 默认阶梯同基础
  lossAmounts: ['3', '3', '3'],
  currentStreak: 0,
  operatorRiskOverride: false,
  // 结果通知默认启用
  resultNotificationEnabled: true,
  resultTemplate: DEFAULT_RESULT_TEMPLATE,
};

export function inspectWebhookRiskControls(
  config: Pick<WebhookConfig, 'filters' | 'bettingMode' | 'operatorRiskOverride'>,
): WebhookRiskControlStatus {
  const warnings: string[] = [];
  if (config.filters.aiApprovedOnly !== DEFAULT_FILTERS.aiApprovedOnly) {
    warnings.push(
      `aiApprovedOnly=${config.filters.aiApprovedOnly} diverges from safe default ${DEFAULT_FILTERS.aiApprovedOnly}`,
    );
  }
  if (config.filters.minWinRate < DEFAULT_FILTERS.minWinRate) {
    warnings.push(
      `minWinRate=${config.filters.minWinRate} is below safe floor ${DEFAULT_FILTERS.minWinRate}`,
    );
  }
  if (config.bettingMode !== DEFAULT_CONFIG.bettingMode) {
    warnings.push(
      `bettingMode=${config.bettingMode} diverges from safe default ${DEFAULT_CONFIG.bettingMode}`,
    );
  }
  const operatorOverride = config.operatorRiskOverride === true;
  const hasUnsafeDrift = warnings.length > 0;
  return {
    safe: !hasUnsafeDrift || operatorOverride,
    operatorOverride,
    liveSignalPushBlocked: hasUnsafeDrift && !operatorOverride,
    warnings,
  };
}

export class WebhookService {
  private static instance: WebhookService;
  private config: WebhookConfig;
  private readonly CONFIG_PATH: string;
  private pushCount = 0;
  private successCount = 0;
  private failCount = 0;
  // 信号去重: 记录最近推送的信号时间戳，防止同一信号重复推送
  private lastPushedSignalTimestamps: Set<string> = new Set();
  private readonly DEDUP_WINDOW_MS = 60 * 1000; // 60秒内的相同时间戳不重复推送
  private lastDedupCleanup = Date.now();

  private constructor() {
    this.CONFIG_PATH = path.join(process.cwd(), 'data', 'webhook-config.json');
    this.config = this.loadConfig();
    const riskStatus = this.getRiskControlStatus();
    if (riskStatus.warnings.length > 0) {
      const override = riskStatus.operatorOverride ? 'OPERATOR_OVERRIDE' : 'LIVE_SIGNAL_PUSH_BLOCKED';
      log.warn(`│ 🚨 Webhook risk-control drift detected: ${override}`, {
        warnings: riskStatus.warnings,
      });
    }
    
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
        const config = { 
          ...DEFAULT_CONFIG, 
          ...parsed,
          filters: { ...DEFAULT_FILTERS, ...(parsed.filters || {}) },
        };
        // 迁移旧版 urls 到 urlConfigs
        if (config.urls && config.urls.length > 0 && (!config.urlConfigs || config.urlConfigs.length === 0)) {
          config.urlConfigs = config.urls.map((url: string) => ({
            url,
            signalEnabled: true,
            resultEnabled: config.resultNotificationEnabled !== false,
          }));
          log.info('│ 🔄 Migrated old urls to urlConfigs');
        }
        // 保持 urls 与 urlConfigs 同步 (兼容性)
        config.urls = (config.urlConfigs || []).map((c: WebhookUrlConfig) => c.url);
        return config;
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

  getRiskControlStatus(): WebhookRiskControlStatus {
    return inspectWebhookRiskControls(this.config);
  }

  // 更新配置
  updateConfig(newConfig: Partial<WebhookConfig>): WebhookConfig {
    this.config = { ...this.config, ...newConfig };
    this.saveConfig();
    return this.getConfig();
  }

  // 添加 Webhook URL
  addUrl(url: string, signalEnabled = true, resultEnabled = true): boolean {
    if (!url) return false;
    // 检查是否已存在
    const exists = this.config.urlConfigs.some(c => c.url === url);
    if (exists) return false;
    
    this.config.urlConfigs.push({ url, signalEnabled, resultEnabled });
    this.config.urls = this.config.urlConfigs.map(c => c.url);
    this.saveConfig();
    log.info(`│ ➕ Webhook URL added: ${url.substring(0, 50)}...`);
    return true;
  }

  // 移除 Webhook URL
  removeUrl(url: string): boolean {
    const index = this.config.urlConfigs.findIndex(c => c.url === url);
    if (index === -1) return false;
    
    this.config.urlConfigs.splice(index, 1);
    this.config.urls = this.config.urlConfigs.map(c => c.url);
    this.saveConfig();
    log.info(`│ ➖ Webhook URL removed: ${url.substring(0, 50)}...`);
    return true;
  }

  // 更新单个 URL 的配置
  updateUrlConfig(url: string, updates: { 
    signalEnabled?: boolean; 
    resultEnabled?: boolean;
    duration5mEnabled?: boolean;
    duration10mEnabled?: boolean;
    duration30mEnabled?: boolean;
  }): boolean {
    const config = this.config.urlConfigs.find(c => c.url === url);
    if (!config) return false;
    
    if (typeof updates.signalEnabled === 'boolean') {
      config.signalEnabled = updates.signalEnabled;
    }
    if (typeof updates.resultEnabled === 'boolean') {
      config.resultEnabled = updates.resultEnabled;
    }
    if (typeof updates.duration5mEnabled === 'boolean') {
      config.duration5mEnabled = updates.duration5mEnabled;
    }
    if (typeof updates.duration10mEnabled === 'boolean') {
      config.duration10mEnabled = updates.duration10mEnabled;
    }
    if (typeof updates.duration30mEnabled === 'boolean') {
      config.duration30mEnabled = updates.duration30mEnabled;
    }
    this.saveConfig();
    log.info(`│ 🔧 Webhook URL config updated: ${url.substring(0, 50)}...`);
    return true;
  }

  // 获取所有 URL 配置
  getUrlConfigs(): WebhookUrlConfig[] {
    return [...this.config.urlConfigs];
  }

  // 设置所有 URLs (兼容旧版)
  setUrls(urls: string[]): void {
    const filtered = urls.filter(u => u && u.trim());
    // 保留已有配置，添加新的
    const existingMap = new Map(this.config.urlConfigs.map(c => [c.url, c]));
    this.config.urlConfigs = filtered.map(url => {
      const existing = existingMap.get(url);
      return existing || { url, signalEnabled: true, resultEnabled: true };
    });
    this.config.urls = filtered;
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
    duration?: string;  // 新增: 信号时长 (5m/10m/30m)
  }): { should: boolean; reason?: string } {
    if (this.getRiskControlStatus().liveSignalPushBlocked) {
      return { should: false, reason: 'Webhook risk controls unsafe' };
    }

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
    
    // 检查时长过滤
    if (params.duration) {
      if (params.duration === '5m' && filters.duration5mEnabled === false) {
        return { should: false, reason: '5分钟信号已禁用' };
      }
      if (params.duration === '10m' && filters.duration10mEnabled === false) {
        return { should: false, reason: '10分钟信号已禁用' };
      }
      if (params.duration === '30m' && filters.duration30mEnabled === false) {
        return { should: false, reason: '30分钟信号已禁用' };
      }
    }
    
    return { should: true };
  }

  // 推送信号
  // duration 参数用于 URL 级别的时长过滤
  async pushSignal(payload: WebhookPayload, type: 'signal' | 'result' = 'signal', duration?: string): Promise<{ success: number; failed: number }> {
    if (!this.config.enabled || this.config.urlConfigs.length === 0) {
      return { success: 0, failed: 0 };
    }

    // 根据类型和时长过滤启用的 URL
    const activeConfigs = this.config.urlConfigs.filter(c => {
      // 基础类型过滤
      if (type === 'signal' && !c.signalEnabled) return false;
      if (type === 'result' && !c.resultEnabled) return false;
      
      // 信号类型时，检查时长过滤 (每个 URL 独立控制)
      if (type === 'signal' && duration) {
        if (duration === '5m' && c.duration5mEnabled === false) return false;
        if (duration === '10m' && c.duration10mEnabled === false) return false;
        if (duration === '30m' && c.duration30mEnabled === false) return false;
      }
      
      return true;
    });

    if (activeConfigs.length === 0) {
      return { success: 0, failed: 0 };
    }

    this.pushCount++;
    let success = 0;
    let failed = 0;

    const promises = activeConfigs.map(async (config) => {
      const url = config.url;
      const maxRetries = 2;  // 最多重试 2 次
      
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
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
            if (attempt > 0) {
              log.info(`│ ✅ Webhook sent to ${url.substring(0, 30)}... (retry ${attempt})`);
            } else {
              log.debug(`│ ✅ Webhook sent to ${url.substring(0, 30)}...`);
            }
            break;  // 成功，退出重试循环
          } else {
            if (attempt === maxRetries) {
              failed++;
              this.failCount++;
              log.warn(`│ ⚠️ Webhook failed (${response.status}): ${url.substring(0, 30)}...`);
            } else {
              log.debug(`│ ⚠️ Webhook retry ${attempt + 1}/${maxRetries} (${response.status}): ${url.substring(0, 30)}...`);
              await new Promise(r => setTimeout(r, 1000));  // 重试前等待 1 秒
            }
          }
        } catch (error: any) {
          if (attempt === maxRetries) {
            failed++;
            this.failCount++;
            log.warn(`│ ❌ Webhook error: ${error.message || 'Unknown'} - ${url.substring(0, 30)}...`);
          } else {
            log.debug(`│ ❌ Webhook retry ${attempt + 1}/${maxRetries}: ${error.message || 'Unknown'} - ${url.substring(0, 30)}...`);
            await new Promise(r => setTimeout(r, 1000));  // 重试前等待 1 秒
          }
        }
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
          `Success: ${success}/${activeConfigs.length}`
        );
      } else {
        const p = payload as WebhookResultPayload;
        log.info(
          `📡 Webhook Result | ` +
          `${p.结果} | ` +
          `${p.今日统计} | ` +
          `Success: ${success}/${activeConfigs.length}`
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
    price?: number;
    strategyId?: string;
  }): WebhookSignalPayload {
    const payload: WebhookSignalPayload = {
      类型: '信号',
      币种: params.symbol,
      方向: params.direction === 'CALL' ? '上涨' : '下跌',
      时长: params.duration,
      金额: params.amount || this.getNextAmount(),
      // 使用统一的中国时间（秒级时间戳，方便下游自行转换）
      开始时间: String(Math.floor(params.timestamp / 1000)),
      策略: simplifyStrategyName(params.strategy),
      AI建议: params.aiApproved ? '同意' : '反对',
      历史胜率: `${params.historicalWinRate}%`,
      推送时间戳ms: String(Date.now()),
    };
    if (params.price !== undefined && params.price > 0) {
      payload.信号价 = params.price.toFixed(2);
    }
    if (params.strategyId) {
      payload.策略ID = params.strategyId;
    }
    return payload;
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

  // 检查是否启用结果通知
  isResultNotificationEnabled(): boolean {
    return this.config.resultNotificationEnabled !== false;
  }

  // 设置结果通知开关
  setResultNotificationEnabled(enabled: boolean): void {
    this.config.resultNotificationEnabled = enabled;
    this.saveConfig();
    log.info(`│ ${enabled ? '✅' : '❌'} Result notification ${enabled ? 'enabled' : 'disabled'}`);
  }

  // 设置结果通知模板
  setResultTemplate(template: string): void {
    this.config.resultTemplate = template;
    this.saveConfig();
    log.info('│ 📝 Result template updated');
  }

  // 获取结果通知模板
  getResultTemplate(): string {
    return this.config.resultTemplate || DEFAULT_RESULT_TEMPLATE;
  }

  // 从结果数据构建 Payload
  buildResultPayload(params: {
    result: 'WIN' | 'LOSS';
    entryTimestamp: number;
    entryPrice: number;
    exitPrice: number;
    strategy: string;
    aiSummary: string;
    todayStats: { 
      wins: number; 
      losses: number; 
      allWins: number; 
      allLosses: number;
      wins5m: number;
      losses5m: number;
      wins10m: number;
      losses10m: number;
    };
  }): WebhookResultPayload | Record<string, any> {
    // 先更新连胜/连亏状态
    this.updateStreak(params.result);

    const pnl = params.exitPrice - params.entryPrice;
    const pnlStr = pnl >= 0 ? `+${pnl.toFixed(2)}` : pnl.toFixed(2);
    
    // 已推送的胜率 (总体)
    const totalPushed = params.todayStats.wins + params.todayStats.losses;
    const pushedWinRate = totalPushed > 0 
      ? Math.round((params.todayStats.wins / totalPushed) * 100) 
      : 0;
    
    // 全部AI批准的胜率
    const totalAll = params.todayStats.allWins + params.todayStats.allLosses;
    const allWinRate = totalAll > 0 
      ? Math.round((params.todayStats.allWins / totalAll) * 100) 
      : 0;
    
    // 5分钟胜率
    const total5m = params.todayStats.wins5m + params.todayStats.losses5m;
    const winRate5m = total5m > 0 
      ? Math.round((params.todayStats.wins5m / total5m) * 100) 
      : 0;
    const stats5mText = total5m > 0 
      ? `5m:${params.todayStats.wins5m}胜${params.todayStats.losses5m}负(${winRate5m}%)`
      : '5m:暂无';
    
    // 10分钟胜率
    const total10m = params.todayStats.wins10m + params.todayStats.losses10m;
    const winRate10m = total10m > 0 
      ? Math.round((params.todayStats.wins10m / total10m) * 100) 
      : 0;
    const stats10mText = total10m > 0 
      ? `10m:${params.todayStats.wins10m}胜${params.todayStats.losses10m}负(${winRate10m}%)`
      : '10m:暂无';
    
    // 统计文本: 分开显示 5m 和 10m
    const pushedStatsText = `${params.todayStats.wins}胜${params.todayStats.losses}负(${pushedWinRate}%)`;
    const allStatsText = `${params.todayStats.allWins}胜${params.todayStats.allLosses}负(${allWinRate}%)`;
    const todayStatsText = `${stats5mText} ${stats10mText}`;
    
    // 如果有自定义模板，使用模板
    const template = this.config.resultTemplate;
    if (template && template !== DEFAULT_RESULT_TEMPLATE) {
      try {
        // 替换模板变量
        const resultText = params.result === 'WIN' ? '成功' : '失败';
        const entryTimeText = this.formatTimestamp(params.entryTimestamp);
        
        const simplifiedStrategy = simplifyStrategyName(params.strategy);
        let filled = template
          .replace(/\{\{result\}\}/g, resultText)
          .replace(/\{\{entryTime\}\}/g, entryTimeText)
          .replace(/\{\{entryPrice\}\}/g, params.entryPrice.toFixed(2))
          .replace(/\{\{exitPrice\}\}/g, params.exitPrice.toFixed(2))
          .replace(/\{\{pnl\}\}/g, pnlStr)
          .replace(/\{\{strategy\}\}/g, simplifiedStrategy)
          .replace(/\{\{aiSummary\}\}/g, params.aiSummary || '暂无总结')
          .replace(/\{\{todayStats\}\}/g, todayStatsText)
          .replace(/\{\{pushedStats\}\}/g, pushedStatsText)
          .replace(/\{\{allStats\}\}/g, allStatsText);
        
        return JSON.parse(filled);
      } catch (e) {
        log.warn('│ ⚠️ Failed to parse result template, using default');
      }
    }
    
    // 默认格式
    return {
      类型: '结果',
      结果: params.result === 'WIN' ? '成功' : '失败',
      入场时间: this.formatTimestamp(params.entryTimestamp),
      入场价: params.entryPrice.toFixed(2),
      结算价: params.exitPrice.toFixed(2),
      盈亏点数: pnlStr,
      策略: simplifyStrategyName(params.strategy),
      AI总结: params.aiSummary || '暂无总结',
      今日统计: todayStatsText,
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
    price?: number;
    strategyId?: string;
  }): WebhookSignalPayload {
    return this.buildSignalPayload(params);
  }

  // 获取统计
  getStats() {
    return {
      urlCount: this.config.urlConfigs.length,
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
      信号价: '63000.00',
      推送时间戳ms: String(Date.now()),
    };

    const targetUrl = url || (this.config.urlConfigs[0]?.url);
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
