'use client';

import { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui';
import { Webhook, X, Plus, Trash2, Send, Check, AlertCircle, Loader2 } from 'lucide-react';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

interface WebhookStats {
  urlCount: number;
  enabled: boolean;
  pushCount: number;
  successCount: number;
  failCount: number;
}

interface WebhookFilters {
  aiApprovedOnly: boolean;
  btcEnabled: boolean;
  ethEnabled: boolean;
  minWinRate: number;
  // 时长过滤
  duration5mEnabled: boolean;
  duration10mEnabled: boolean;
  duration30mEnabled: boolean;
}

type BettingMode = 'flat' | 'win_ladder' | 'loss_ladder';

// 单个 URL 配置
interface WebhookUrlConfig {
  url: string;
  signalEnabled: boolean;
  resultEnabled: boolean;
  // 时长过滤 (每个 URL 独立控制)
  duration5mEnabled?: boolean;
  duration10mEnabled?: boolean;
  duration30mEnabled?: boolean;
}

interface WebhookConfig {
  urls: string[];                  // 兼容旧版
  urlConfigs: WebhookUrlConfig[];  // 新版: 每个 URL 的独立配置
  enabled: boolean;
  timeout: number;
  filters: WebhookFilters;
  defaultAmount?: string;          // 兼容旧字段
  bettingMode?: BettingMode;       // 金额策略
  baseAmount?: string;             // 基础金额
  winAmounts?: string[];           // 1/2/3 连胜金额
  lossAmounts?: string[];          // 1/2/3 连败金额
  currentStreak?: number;          // 当前连胜/连亏
  resultNotificationEnabled?: boolean;  // 结果通知开关
  resultTemplate?: string;         // 结果通知模板
}

const DEFAULT_FILTERS: WebhookFilters = {
  aiApprovedOnly: true,
  btcEnabled: true,
  ethEnabled: true,
  minWinRate: 0,
  // 默认推送所有时长
  duration5mEnabled: true,
  duration10mEnabled: true,
  duration30mEnabled: true,
};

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

export function WebhookConfig() {
  const [isOpen, setIsOpen] = useState(false);
  const [config, setConfig] = useState<WebhookConfig>({ 
    urls: [], 
    urlConfigs: [],
    enabled: true, 
    timeout: 5000, 
    filters: DEFAULT_FILTERS, 
    defaultAmount: '3',
    bettingMode: 'flat',
    baseAmount: '3',
    winAmounts: ['3', '3', '3'],
    lossAmounts: ['3', '3', '3'],
    currentStreak: 0,
    resultNotificationEnabled: true,
    resultTemplate: DEFAULT_RESULT_TEMPLATE,
  });
  const [stats, setStats] = useState<WebhookStats | null>(null);
  const [newUrl, setNewUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [testingUrl, setTestingUrl] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ url: string; success: boolean; message: string } | null>(null);

  const fetchConfig = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/api/webhook/config`);
      const data = await res.json();
      if (data.success) {
        setConfig(data.config);
        setStats(data.stats);
      }
    } catch (err) {
      console.error('Failed to fetch webhook config:', err);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      fetchConfig();
    }
  }, [isOpen, fetchConfig]);

  const handleAddUrl = async () => {
    const urlToAdd = newUrl.trim();
    if (!urlToAdd) return;
    
    // 基本 URL 验证
    try {
      new URL(urlToAdd);
    } catch {
      alert('请输入有效的 URL');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/webhook/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: urlToAdd }),
      });
      const data = await res.json();
      if (data.success) {
        setNewUrl('');
        // 直接更新本地状态
        if (data.config) {
          setConfig(data.config);
          setStats(prev => prev ? { ...prev, urlCount: data.config.urls.length } : null);
        } else {
          await fetchConfig();
        }
      } else {
        alert(data.error || data.message || '添加失败');
      }
    } catch (err) {
      console.error('Failed to add URL:', err);
      alert('添加失败，请检查网络连接');
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveUrl = async (urlToRemove: string) => {
    if (!confirm(`确定要删除这个地址吗？\n${urlToRemove}`)) {
      return;
    }
    
    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/webhook/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: urlToRemove }),
      });
      const data = await res.json();
      if (data.success) {
        // 直接更新本地状态
        if (data.config) {
          setConfig(data.config);
          setStats(prev => prev ? { ...prev, urlCount: data.config.urls.length } : null);
        } else {
          await fetchConfig();
        }
      } else {
        alert(data.error || '删除失败');
      }
    } catch (err) {
      console.error('Failed to remove URL:', err);
      alert('删除失败，请检查网络连接');
    } finally {
      setLoading(false);
    }
  };

  const handleToggle = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/webhook/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !config.enabled }),
      });
      const data = await res.json();
      if (data.success) {
        fetchConfig();
      }
    } catch (err) {
      console.error('Failed to toggle webhook:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleFilterChange = async (key: keyof WebhookFilters, value: boolean | number) => {
    try {
      const res = await fetch(`${API_URL}/api/webhook/filters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [key]: value }),
      });
      const data = await res.json();
      if (data.success) {
        setConfig(prev => ({
          ...prev,
          filters: data.filters,
        }));
      }
    } catch (err) {
      console.error('Failed to update filter:', err);
    }
  };

  const saveSettings = async (payload: Partial<{
    defaultAmount: string;
    bettingMode: BettingMode;
    baseAmount: string;
    winAmounts: string[];
    lossAmounts: string[];
    resultNotificationEnabled: boolean;
    resultTemplate: string;
  }>) => {
    try {
      const res = await fetch(`${API_URL}/api/webhook/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.success && data.config) {
        setConfig(data.config);
      }
    } catch (err) {
      console.error('Failed to update webhook settings:', err);
    }
  };

  const handleAmountSave = async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;

    if (Number.isNaN(Number(trimmed)) || Number(trimmed) <= 0) {
      alert('请输入大于 0 的金额');
      return;
    }

    await saveSettings({ defaultAmount: trimmed, baseAmount: trimmed });
  };

  // 更新单个 URL 的配置
  const handleUrlConfigChange = async (
    url: string, 
    key: 'signalEnabled' | 'resultEnabled' | 'duration5mEnabled' | 'duration10mEnabled' | 'duration30mEnabled', 
    value: boolean
  ) => {
    try {
      const res = await fetch(`${API_URL}/api/webhook/url-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, [key]: value }),
      });
      const data = await res.json();
      if (data.success && data.config) {
        setConfig(data.config);
      }
    } catch (err) {
      console.error('Failed to update URL config:', err);
    }
  };

  const handleTest = async (url?: string) => {
    setTestingUrl(url || 'all');
    setTestResult(null);
    try {
      const res = await fetch(`${API_URL}/api/webhook/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (data.success) {
        const results = data.results || [];
        if (results.length > 0) {
          const successCount = results.filter((r: { success: boolean }) => r.success).length;
          setTestResult({
            url: url || 'all',
            success: successCount > 0,
            message: url 
              ? (results[0].success ? '推送成功' : results[0].error)
              : `${successCount}/${results.length} 成功`,
          });
        }
      }
    } catch (err) {
      setTestResult({
        url: url || 'all',
        success: false,
        message: '测试失败',
      });
    } finally {
      setTestingUrl(null);
      // 3秒后清除测试结果
      setTimeout(() => setTestResult(null), 3000);
    }
  };

  return (
    <>
      {/* Webhook 按钮 */}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setIsOpen(true)}
        className="w-9 h-9 p-0 relative"
        aria-label="Webhook 配置"
      >
        <Webhook className="h-4 w-4" />
        {stats && stats.urlCount > 0 && (
          <span className="absolute -top-1 -right-1 w-4 h-4 bg-accent text-accent-foreground text-[10px] font-bold rounded-full flex items-center justify-center">
            {stats.urlCount}
          </span>
        )}
      </Button>

      {/* 弹窗 - 使用 Portal 渲染到 body */}
      {isOpen && typeof document !== 'undefined' && createPortal(
        <div 
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
        >
          {/* 背景遮罩 */}
          <div 
            className="fixed inset-0 bg-black/60 backdrop-blur-sm"
            onClick={() => setIsOpen(false)}
          />
          
          {/* 弹窗内容 */}
          <div className="relative z-10 bg-card border border-border rounded-xl shadow-2xl w-full max-w-lg max-h-[85vh] overflow-hidden">
            {/* 标题栏 */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <div className="flex items-center gap-3">
                <Webhook className="h-5 w-5 text-accent" />
                <h2 className="text-lg font-semibold">Webhook 推送配置</h2>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsOpen(false)}
                className="w-8 h-8 p-0"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            {/* 内容区 */}
            <div className="p-6 space-y-6 overflow-y-auto max-h-[calc(80vh-140px)]">
              {/* 启用开关 */}
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-medium">启用推送</p>
                  <p className="text-sm text-muted-foreground">AI 同意的信号将自动推送到配置的 URL</p>
                </div>
                <button
                  onClick={handleToggle}
                  disabled={loading}
                  className={`relative w-12 h-6 rounded-full transition-colors ${
                    config.enabled ? 'bg-accent' : 'bg-muted'
                  }`}
                >
                  <span
                    className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                      config.enabled ? 'left-7' : 'left-1'
                    }`}
                  />
                </button>
              </div>

              {/* 统计信息 */}
              {stats && (
                <div className="grid grid-cols-3 gap-3">
                  <div className="bg-muted rounded-lg p-3 text-center">
                    <p className="text-2xl font-mono font-bold">{stats.pushCount}</p>
                    <p className="text-xs text-muted-foreground">总推送</p>
                  </div>
                  <div className="bg-muted rounded-lg p-3 text-center">
                    <p className="text-2xl font-mono font-bold text-bull">{stats.successCount}</p>
                    <p className="text-xs text-muted-foreground">成功</p>
                  </div>
                  <div className="bg-muted rounded-lg p-3 text-center">
                    <p className="text-2xl font-mono font-bold text-bear">{stats.failCount}</p>
                    <p className="text-xs text-muted-foreground">失败</p>
                  </div>
                </div>
              )}

              {/* 过滤设置 */}
              <div className="space-y-3">
                <p className="font-medium">推送过滤</p>
                
                {/* AI 同意开关 */}
                <div className="flex items-center justify-between bg-muted rounded-lg p-3">
                  <div>
                    <p className="text-sm font-medium">仅 AI 同意</p>
                    <p className="text-xs text-muted-foreground">只推送 AI 同意的信号</p>
                  </div>
                  <button
                    onClick={() => handleFilterChange('aiApprovedOnly', !config.filters.aiApprovedOnly)}
                    className={`relative w-10 h-5 rounded-full transition-colors ${
                      config.filters.aiApprovedOnly ? 'bg-accent' : 'bg-border'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
                        config.filters.aiApprovedOnly ? 'left-5' : 'left-0.5'
                      }`}
                    />
                  </button>
                </div>

                {/* 币种选择 */}
                <div className="flex gap-2">
                  <button
                    onClick={() => handleFilterChange('btcEnabled', !config.filters.btcEnabled)}
                    className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                      config.filters.btcEnabled
                        ? 'bg-accent text-accent-foreground'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    BTC 信号
                  </button>
                  <button
                    onClick={() => handleFilterChange('ethEnabled', !config.filters.ethEnabled)}
                    className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                      config.filters.ethEnabled
                        ? 'bg-accent text-accent-foreground'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    ETH 信号
                  </button>
                </div>

                {/* 最低胜率 */}
                <div className="bg-muted rounded-lg p-3">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-sm font-medium">最低历史胜率</p>
                    <span className="text-sm font-mono text-accent">{config.filters.minWinRate}%</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="80"
                    step="5"
                    value={config.filters.minWinRate}
                    onChange={(e) => handleFilterChange('minWinRate', parseInt(e.target.value))}
                    className="w-full h-2 bg-border rounded-lg appearance-none cursor-pointer accent-accent"
                  />
                  <div className="flex justify-between text-xs text-muted-foreground mt-1">
                    <span>不限制</span>
                    <span>80%</span>
                  </div>
                </div>

                {/* 金额策略设置 */}
                <div className="bg-muted rounded-lg p-3 space-y-3">
                  <div className="flex items-center justify-between mb-1">
                    <p className="text-sm font-medium">金额策略</p>
                    <span className="text-xs text-muted-foreground">用于 Webhook 中的「金额」字段</span>
                  </div>

                  {/* 模式切换 */}
                  <div className="flex gap-2 text-xs">
                    {([
                      { key: 'flat', label: '方案1 平投' },
                      { key: 'win_ladder', label: '方案2 浮盈加仓' },
                      { key: 'loss_ladder', label: '方案3 浮亏加仓' },
                    ] as { key: BettingMode; label: string }[]).map((m) => (
                      <button
                        key={m.key}
                        onClick={() => {
                          setConfig(prev => ({ ...prev, bettingMode: m.key }));
                          saveSettings({ bettingMode: m.key });
                        }}
                        className={`flex-1 px-2 py-1.5 rounded-md border text-[11px] font-medium transition-colors ${
                          (config.bettingMode || 'flat') === m.key
                            ? 'bg-accent text-accent-foreground border-accent'
                            : 'bg-background text-muted-foreground border-border hover:bg-muted'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {/* 基础金额 */}
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground w-16">基础金额</span>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={config.baseAmount ?? config.defaultAmount ?? '3'}
                      onChange={(e) =>
                        setConfig(prev => ({ ...prev, baseAmount: e.target.value }))
                      }
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (!v) return;
                        if (Number.isNaN(Number(v)) || Number(v) <= 0) {
                          alert('请输入大于 0 的金额');
                          return;
                        }
                        saveSettings({ baseAmount: v, defaultAmount: v });
                      }}
                      className="w-24 bg-background border border-border rounded-lg px-3 py-1.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                    <span className="text-xs text-muted-foreground">单位例如 USDT</span>
                  </div>

                  {/* 浮盈加仓梯度 */}
                  {(config.bettingMode || 'flat') === 'win_ladder' && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">连续盈利加仓 (赢了才进阶，输一次回到基础)</p>
                      {['1 连胜', '2 连胜', '3 连胜及以上'].map((label, idx) => (
                        <div key={label} className="flex items-center gap-2">
                          <span className="text-xs text-muted-foreground w-16">{label}</span>
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={(config.winAmounts || ['3', '3', '3'])[idx]}
                            onChange={(e) => {
                              const arr = [...(config.winAmounts || ['3', '3', '3'])];
                              arr[idx] = e.target.value;
                              setConfig(prev => ({ ...prev, winAmounts: arr }));
                            }}
                            onBlur={(e) => {
                              const arr = [...(config.winAmounts || ['3', '3', '3'])];
                              if (!arr[idx]) arr[idx] = config.baseAmount || config.defaultAmount || '3';
                              saveSettings({ winAmounts: arr });
                            }}
                            className="w-24 bg-background border border-border rounded-lg px-3 py-1.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent"
                          />
                        </div>
                      ))}
                    </div>
                  )}

              {/* 浮亏加仓梯度 */}
                  {(config.bettingMode || 'flat') === 'loss_ladder' && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">连续亏损加仓 (亏了才进阶，赢一次回到基础)</p>
                      {['1 连败', '2 连败', '3 连败及以上'].map((label, idx) => (
                        <div key={label} className="flex items-center gap-2">
                          <span className="text-xs text-muted-foreground w-16">{label}</span>
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={(config.lossAmounts || ['3', '3', '3'])[idx]}
                            onChange={(e) => {
                              const arr = [...(config.lossAmounts || ['3', '3', '3'])];
                              arr[idx] = e.target.value;
                              setConfig(prev => ({ ...prev, lossAmounts: arr }));
                            }}
                            onBlur={(e) => {
                              const arr = [...(config.lossAmounts || ['3', '3', '3'])];
                              if (!arr[idx]) arr[idx] = config.baseAmount || config.defaultAmount || '3';
                              saveSettings({ lossAmounts: arr });
                            }}
                            className="w-24 bg-background border border-border rounded-lg px-3 py-1.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 结果通知设置 */}
                <div className="bg-muted rounded-lg p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium">结果通知</p>
                      <p className="text-xs text-muted-foreground">交易结算后推送结果</p>
                    </div>
                    <button
                      onClick={() => {
                        const newValue = !config.resultNotificationEnabled;
                        setConfig(prev => ({ ...prev, resultNotificationEnabled: newValue }));
                        saveSettings({ resultNotificationEnabled: newValue });
                      }}
                      className={`relative w-10 h-5 rounded-full transition-colors ${
                        config.resultNotificationEnabled !== false ? 'bg-accent' : 'bg-border'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
                          config.resultNotificationEnabled !== false ? 'left-5' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>

                  {/* 结果通知模板 */}
                  {config.resultNotificationEnabled !== false && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <p className="text-xs text-muted-foreground">通知模板 (JSON)</p>
                        <button
                          onClick={() => {
                            setConfig(prev => ({ ...prev, resultTemplate: DEFAULT_RESULT_TEMPLATE }));
                            saveSettings({ resultTemplate: DEFAULT_RESULT_TEMPLATE });
                          }}
                          className="text-xs text-accent hover:underline"
                        >
                          重置默认
                        </button>
                      </div>
                      <textarea
                        value={config.resultTemplate || DEFAULT_RESULT_TEMPLATE}
                        onChange={(e) => setConfig(prev => ({ ...prev, resultTemplate: e.target.value }))}
                        onBlur={(e) => {
                          // 验证 JSON 格式
                          try {
                            JSON.parse(e.target.value);
                            saveSettings({ resultTemplate: e.target.value });
                          } catch {
                            alert('JSON 格式错误，请检查模板');
                          }
                        }}
                        rows={8}
                        className="w-full bg-background border border-border rounded-lg px-3 py-2 text-xs font-mono placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-accent resize-none"
                        placeholder={DEFAULT_RESULT_TEMPLATE}
                      />
                      <p className="text-xs text-muted-foreground">
                        可用变量: {'{{result}}'} {'{{entryTime}}'} {'{{entryPrice}}'} {'{{exitPrice}}'} {'{{pnl}}'} {'{{strategy}}'} {'{{aiSummary}}'} {'{{todayStats}}'}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* URL 列表 */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="font-medium">推送地址</p>
                  {config.urls.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleTest()}
                      disabled={testingUrl !== null}
                      className="text-xs"
                    >
                      {testingUrl === 'all' ? (
                        <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                      ) : (
                        <Send className="h-3 w-3 mr-1" />
                      )}
                      测试全部
                    </Button>
                  )}
                </div>

              {(config.urlConfigs?.length || 0) === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <Webhook className="h-8 w-8 mx-auto mb-2 opacity-50" />
                    <p className="text-sm">暂无推送地址</p>
                    <p className="text-xs">添加 Webhook URL 以接收交易信号</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {config.urlConfigs.map((urlConfig, index) => (
                      <div
                        key={index}
                        className="bg-muted rounded-lg p-3 space-y-2"
                      >
                        {/* URL 地址行 */}
                        <div className="flex items-center gap-2">
                          <span className="flex-1 text-sm font-mono truncate" title={urlConfig.url}>
                            {urlConfig.url}
                          </span>
                          
                          {/* 测试结果显示 */}
                          {testResult && testResult.url === urlConfig.url && (
                            testResult.success ? (
                              <Check className="h-4 w-4 text-bull flex-shrink-0" />
                            ) : (
                              <AlertCircle className="h-4 w-4 text-bear flex-shrink-0" />
                            )
                          )}
                          
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleTest(urlConfig.url)}
                            disabled={testingUrl !== null}
                            className="w-8 h-8 p-0 flex-shrink-0"
                            title="测试此 URL"
                          >
                            {testingUrl === urlConfig.url ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRemoveUrl(urlConfig.url)}
                            disabled={loading}
                            className="w-8 h-8 p-0 flex-shrink-0 text-bear hover:text-bear hover:bg-bear/10"
                            title="删除"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                        
                        {/* 独立开关: 推送信号 / 推送结果 */}
                        <div className="flex items-center gap-4 pt-1 border-t border-border/50">
                          {/* 推送信号开关 */}
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground">推送信号</span>
                            <button
                              onClick={() => handleUrlConfigChange(urlConfig.url, 'signalEnabled', !urlConfig.signalEnabled)}
                              className={`relative w-9 h-5 rounded-full transition-colors ${
                                urlConfig.signalEnabled ? 'bg-accent' : 'bg-border'
                              }`}
                            >
                              <span
                                className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
                                  urlConfig.signalEnabled ? 'left-4' : 'left-0.5'
                                }`}
                              />
                            </button>
                          </div>
                          
                          {/* 时长过滤按钮 (只在信号启用时显示) */}
                          {urlConfig.signalEnabled && (
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => handleUrlConfigChange(urlConfig.url, 'duration5mEnabled', urlConfig.duration5mEnabled === false)}
                                className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
                                  urlConfig.duration5mEnabled !== false
                                    ? 'bg-accent text-accent-foreground'
                                    : 'bg-border text-muted-foreground'
                                }`}
                              >
                                5m
                              </button>
                              <button
                                onClick={() => handleUrlConfigChange(urlConfig.url, 'duration10mEnabled', urlConfig.duration10mEnabled === false)}
                                className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
                                  urlConfig.duration10mEnabled !== false
                                    ? 'bg-accent text-accent-foreground'
                                    : 'bg-border text-muted-foreground'
                                }`}
                              >
                                10m
                              </button>
                              <button
                                onClick={() => handleUrlConfigChange(urlConfig.url, 'duration30mEnabled', urlConfig.duration30mEnabled === false)}
                                className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
                                  urlConfig.duration30mEnabled !== false
                                    ? 'bg-accent text-accent-foreground'
                                    : 'bg-border text-muted-foreground'
                                }`}
                              >
                                30m
                              </button>
                            </div>
                          )}
                          
                          {/* 推送结果开关 */}
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground">推送结果</span>
                            <button
                              onClick={() => handleUrlConfigChange(urlConfig.url, 'resultEnabled', !urlConfig.resultEnabled)}
                              className={`relative w-9 h-5 rounded-full transition-colors ${
                                urlConfig.resultEnabled ? 'bg-accent' : 'bg-border'
                              }`}
                            >
                              <span
                                className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
                                  urlConfig.resultEnabled ? 'left-4' : 'left-0.5'
                                }`}
                              />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* 添加新 URL */}
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={newUrl}
                    onChange={(e) => setNewUrl(e.target.value)}
                    placeholder="https://your-webhook-url.com/endpoint"
                    className="flex-1 bg-muted border border-border rounded-lg px-3 py-2 text-sm font-mono placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-accent"
                    onKeyDown={(e) => e.key === 'Enter' && handleAddUrl()}
                  />
                  <Button
                    onClick={handleAddUrl}
                    disabled={loading || !newUrl.trim()}
                    className="px-4"
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* 推送格式说明 */}
              <div className="bg-muted/50 rounded-lg p-4">
                <p className="text-sm font-medium mb-2">推送数据格式</p>
                <pre className="text-xs font-mono text-muted-foreground whitespace-pre-wrap">
{`{
  "币种": "BTCUSDT",
  "方向": "上涨",
  "时长": "10m",
  "金额": "${config.baseAmount || config.defaultAmount || '3'}",
  "开始时间": "1736611200",
  "策略": "RSI超卖反弹",
  "AI建议": "同意",
  "历史胜率": "65%"
}`}
                </pre>
              </div>
            </div>

            {/* 底部按钮栏 */}
            <div className="flex items-center justify-between px-6 py-4 border-t border-border bg-muted/30">
              <p className="text-xs text-muted-foreground">
                {(config.urlConfigs?.length || 0) > 0 
                  ? `已配置 ${config.urlConfigs.length} 个地址` 
                  : '添加 URL 后自动保存'}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  onClick={() => handleTest()}
                  disabled={testingUrl !== null || (config.urlConfigs?.length || 0) === 0}
                >
                  {testingUrl === 'all' ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4 mr-2" />
                  )}
                  测试推送
                </Button>
                <Button onClick={() => setIsOpen(false)}>
                  <Check className="h-4 w-4 mr-2" />
                  完成
                </Button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
