'use client';

/**
 * 策略分析表组件（也是前端的"策略库"）
 * 
 * 显示所有正在使用的策略，并支持：
 * - 启用/禁用
 * - 查看历史胜率
 * - 实时统计（运行时触发信号的胜率）
 * - 删除（前端隐藏 + 自动禁用）
 * - 运行状态指示器（绿色点 = 当前 session + regime 匹配）
 * - 添加到深度模拟回测
 */

import React, { useEffect, useState, useCallback } from 'react';
import { Switch } from '@/components/ui/switch';
import { useRouter } from 'next/navigation';
import { 
  TrendingUp, 
  TrendingDown, 
  Clock, 
  BarChart3,
  RefreshCw,
  Power,
  PowerOff,
  ChevronDown,
  ChevronUp,
  Info,
  Trash2,
  Brain,
  X,
} from 'lucide-react';
import type { DeepSimStrategy } from '@/lib/api';
import { StrategyDetailPanel } from './StrategyDetailPanel';

// 策略配置类型
interface StrategyConfig {
  id: string;
  name: string;
  description: string;
  direction: 'long' | 'short';
  holdingPeriod?: '5m' | '10m' | '30m';  // 持仓周期
  enabled: boolean;
  sessions: string[];
  regimes: string[];
  historicalWinRate: number;
  historicalTrades: number;
  stats: {
    totalTrades: number;
    wins: number;
    losses: number;
    winRate: number;
    lastUpdated: number;
  };
}

interface StrategySummary {
  total: number;
  enabled: number;
  bySession: Record<string, number>;
  byDirection: Record<string, number>;
  avgWinRate: number;
}

// 软删除（前端隐藏）使用的 localStorage key
const HIDDEN_STRATEGY_KEY = 'cryptopulse_hidden_strategies';
// 深度模拟策略存储 key
const DEEP_SIM_STORAGE_KEY = 'cryptopulse_deep_sim_strategies';

// API 基础 URL
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

/**
 * 获取当前交易时段 (基于 UTC 时间)
 * asia: UTC 00:00-08:00 (北京 08:00-16:00)
 * europe: UTC 08:00-13:00 (北京 16:00-21:00)
 * us: UTC 13:00-21:00 (北京 21:00-05:00)
 * late: UTC 21:00-00:00 (北京 05:00-08:00)
 */
function getCurrentSession(): string {
  const utcHour = new Date().getUTCHours();
  if (utcHour >= 0 && utcHour < 8) return 'asia';
  if (utcHour >= 8 && utcHour < 13) return 'europe';
  if (utcHour >= 13 && utcHour < 21) return 'us';
  return 'late';
}

// 时段配置
const sessionConfig: Record<string, { label: string; color: string }> = {
  asia: { label: '亚盘', color: 'bg-yellow-500/20 text-yellow-400' },
  europe: { label: '欧盘', color: 'bg-blue-500/20 text-blue-400' },
  us: { label: '美盘', color: 'bg-green-500/20 text-green-400' },
  late: { label: '晚盘', color: 'bg-purple-500/20 text-purple-400' },
};

// v4.0 行情配置 - 只有 3 种
const regimeConfig: Record<string, { label: string; color: string }> = {
  'BULLISH': { label: '上涨', color: 'bg-green-500/20 text-green-400' },
  'BEARISH': { label: '下跌', color: 'bg-red-500/20 text-red-400' },
  'SIDEWAYS': { label: '震荡', color: 'bg-gray-500/20 text-gray-400' },
};

interface StrategyAnalysisTableProps {
  symbol?: string;  // 'BTCUSDT' | 'ETHUSDT'
}

export function StrategyAnalysisTable({ symbol = 'BTCUSDT' }: StrategyAnalysisTableProps) {
  const [strategies, setStrategies] = useState<StrategyConfig[]>([]);
  const [summary, setSummary] = useState<StrategySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toggleLoading, setToggleLoading] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);
  // 前端软删除的策略（隐藏但不动后端配置文件）
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());

  // 获取策略列表
  const fetchStrategies = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/strategies?symbol=${symbol}`);
      const data = await res.json();
      
      if (data.success) {
        setStrategies(data.data.strategies);
        setSummary(data.data.summary);
        setError(null);
      } else {
        setError(data.error || '获取策略失败');
      }
    } catch (err) {
      setError('无法连接服务器');
    } finally {
      setLoading(false);
    }
  }, [symbol]);

  // 切换策略开关
  const toggleStrategy = async (id: string, enabled: boolean) => {
    setToggleLoading(id);
    try {
      const res = await fetch(`${API_BASE}/api/strategies/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, enabled, symbol }),
      });
      const data = await res.json();
      
      if (data.success) {
        // 更新本地状态
        setStrategies(prev => 
          prev.map(s => s.id === id ? { ...s, enabled } : s)
        );
        // 重新获取摘要
        fetchStrategies();
      }
    } catch (err) {
      console.error('Toggle strategy failed:', err);
    } finally {
      setToggleLoading(null);
    }
  };

  // 全部启用
  const enableAll = async () => {
    setToggleLoading('all');
    try {
      await fetch(`${API_BASE}/api/strategies/enable-all`, { 
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol }),
      });
      fetchStrategies();
    } catch (err) {
      console.error('Enable all failed:', err);
    } finally {
      setToggleLoading(null);
    }
  };

  // 全部禁用
  const disableAll = async () => {
    setToggleLoading('all');
    try {
      await fetch(`${API_BASE}/api/strategies/disable-all`, { 
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol }),
      });
      fetchStrategies();
    } catch (err) {
      console.error('Disable all failed:', err);
    } finally {
      setToggleLoading(null);
    }
  };

  useEffect(() => {
    fetchStrategies();
    // 每30秒刷新一次
    const interval = setInterval(fetchStrategies, 30000);
    return () => clearInterval(interval);
  }, [fetchStrategies]);

  // 加载前端“已删除”的策略 ID
  useEffect(() => {
    try {
      const saved = localStorage.getItem(HIDDEN_STRATEGY_KEY);
      if (saved) {
        const arr: string[] = JSON.parse(saved);
        setHiddenIds(new Set(arr));
      }
    } catch {
      // ignore
    }
  }, []);

  // 软删除：禁用 + 前端隐藏
  const deleteStrategy = async (id: string) => {
    await toggleStrategy(id, false);
    setHiddenIds(prev => {
      const next = new Set(prev);
      next.add(id);
      localStorage.setItem(HIDDEN_STRATEGY_KEY, JSON.stringify(Array.from(next)));
      return next;
    });
  };

  // 策略详情面板状态
  const [showDetailPanel, setShowDetailPanel] = useState(false);
  const [detailStrategy, setDetailStrategy] = useState<StrategyConfig | null>(null);
  
  // AI 指令弹窗状态
  const [showAiModal, setShowAiModal] = useState(false);
  const [selectedStrategy, setSelectedStrategy] = useState<StrategyConfig | null>(null);
  const [aiInstruction, setAiInstruction] = useState<{
    lossFeatures: string[];
    winFeatures: string[];
    rejectConditions: string[];
    approveConditions: string[];
    summary: string;
  } | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  // 查看 AI 指令 - 优先从后端数据库读取
  const viewAiInstruction = async (s: StrategyConfig) => {
    setSelectedStrategy(s);
    setShowAiModal(true);
    setAiLoading(true);
    setAiInstruction(null);
    
    try {
      // 1. 优先从后端获取 AI 指令
      const backendRes = await fetch(`${API_BASE}/api/strategies/${encodeURIComponent(s.id)}/ai-instruction`);
      const backendData = await backendRes.json();
      
      if (backendData.success && backendData.data?.aiInstruction) {
        setAiInstruction(backendData.data.aiInstruction);
        setAiLoading(false);
        return;
      }
      
      // 2. 后端没有，从 localStorage 查找缓存
      const stored = localStorage.getItem(DEEP_SIM_STORAGE_KEY);
      const list: DeepSimStrategy[] = stored ? JSON.parse(stored) : [];
      const found = list.find(item => item.id === s.id || item.composition === s.name);
      if (found?.aiInstruction) {
        setAiInstruction(found.aiInstruction);
        setAiLoading(false);
        return;
      }
      
      // 3. 都没有，从后端获取该策略的历史交易并调用 AI 分析
      const tradesRes = await fetch(`${API_BASE}/api/trades/history?limit=1000&strategyId=${encodeURIComponent(s.id)}`);
      const tradesData = await tradesRes.json();
      
      if (!tradesData.success || !tradesData.trades || tradesData.trades.length < 5) {
        // 交易数不足，无法分析
        setAiLoading(false);
        return;
      }
      
      // 4. 转换为 DeepSimTrade 格式
      const trades = tradesData.trades.map((t: any) => ({
        id: t.id,
        entryTime: t.timestamp,
        entryPrice: t.entryPrice,
        exitTime: t.timestamp + (t.duration === '10m' ? 600000 : 1800000),
        exitPrice: t.exitPrice || t.entryPrice,
        direction: t.direction,
        result: t.result,
        pnl: 0,
        indicators: {
          rsi: t.marketContext?.rsi || 50,
          bbPosition: t.marketContext?.bollingerPosition || 'middle',
          bbWidth: 2,
          bbUpper: 0,
          bbLower: 0,
          macdHist: null,
          mom5: 0,
          mom10: 0,
          cvd: t.marketContext?.cvd || 0,
          atrPercent: 0,
          volRatio: 1,
          regime: t.marketContext?.regime || 'SIDEWAYS',
          session: t.session || 'asia',
        },
      }));
      
      // 5. 调用 AI 分析
      const analysisRes = await fetch(`${API_BASE}/api/deep-sim/analyze-loss-pattern`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trades, strategyId: s.id }),
      });
      const analysisData = await analysisRes.json();
      
      if (analysisData.success && analysisData.data?.aiAnalysis) {
        const ai = analysisData.data.aiAnalysis;
        const newInstruction = {
          lossFeatures: ai.lossFeatures || [],
          winFeatures: ai.winFeatures || [],
          rejectConditions: ai.rejectConditions || [],
          approveConditions: ai.approveConditions || [],
          summary: ai.summary || '',
          analyzedAt: Date.now(),
        };
        setAiInstruction(newInstruction);
        
        // 6. 保存到后端数据库
        try {
          await fetch(`${API_BASE}/api/strategies/${encodeURIComponent(s.id)}/ai-instruction`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ aiInstruction: newInstruction }),
          });
        } catch {
          // 保存失败时不影响显示
        }
        
        // 7. 同时缓存到 localStorage
        const ds: DeepSimStrategy = {
          id: s.id,
          composition: s.name,
          params: {},
          factorCount: 1,
          metrics: { winRate: s.historicalWinRate, signals: s.historicalTrades, pnl: 0 },
          aiInstruction: newInstruction,
        };
        const updatedList = list.filter(item => item.id !== s.id);
        updatedList.push(ds);
        localStorage.setItem(DEEP_SIM_STORAGE_KEY, JSON.stringify(updatedList));
      }
    } catch (err) {
      console.error('AI 分析失败:', err);
    } finally {
      setAiLoading(false);
    }
  };

  // 当前行情（从 /api/regime/status 获取一次即可）
  const [currentRegime, setCurrentRegime] = useState<string>('SIDEWAYS');
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/regime/status`);
        const data = await res.json();
        if (data.current) setCurrentRegime(data.current);
      } catch {/* ignore */}
    })();
  }, []);

  // 筛选开关状态
  const FILTER_STORAGE_KEY = 'cryptopulse_filter_settings';
  const [enableRegimeFilter, setEnableRegimeFilter] = useState(true);
  const [enableSessionFilter, setEnableSessionFilter] = useState(true);
  // 周期筛选
  const [periodFilter, setPeriodFilter] = useState<'all' | '3m' | '5m' | '10m' | '15m' | '30m'>('all');

  // 加载筛选设置
  useEffect(() => {
    try {
      const saved = localStorage.getItem(FILTER_STORAGE_KEY);
      if (saved) {
        const settings = JSON.parse(saved);
        if (typeof settings.enableRegimeFilter === 'boolean') {
          setEnableRegimeFilter(settings.enableRegimeFilter);
        }
        if (typeof settings.enableSessionFilter === 'boolean') {
          setEnableSessionFilter(settings.enableSessionFilter);
        }
      }
    } catch {/* ignore */}
  }, []);

  // 保存筛选设置
  const saveFilterSettings = (regime: boolean, session: boolean) => {
    localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify({
      enableRegimeFilter: regime,
      enableSessionFilter: session,
    }));
  };

  // 切换行情筛选
  const toggleRegimeFilter = async (enabled: boolean) => {
    setEnableRegimeFilter(enabled);
    saveFilterSettings(enabled, enableSessionFilter);
    // 同步到后端
    try {
      await fetch(`${API_BASE}/api/strategies/filter-settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enableRegimeFilter: enabled, enableSessionFilter }),
      });
    } catch {/* ignore */}
  };

  // 切换时段筛选
  const toggleSessionFilter = async (enabled: boolean) => {
    setEnableSessionFilter(enabled);
    saveFilterSettings(enableRegimeFilter, enabled);
    // 同步到后端
    try {
      await fetch(`${API_BASE}/api/strategies/filter-settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enableRegimeFilter, enableSessionFilter: enabled }),
      });
    } catch {/* ignore */}
  };

  // 判断策略是否在当前运行（匹配 session + regime）
  const isStrategyActiveNow = (s: StrategyConfig, regime: string) => {
    const session = getCurrentSession();
    const sessionOk = s.sessions?.includes(session);
    const regimeOk = s.regimes?.includes(regime);
    return Boolean(sessionOk && regimeOk);
  };

  // 按胜率排序，并过滤掉前端标记为删除的策略
  // 运行中的策略优先排在最前面
  // 当前观察名单 (shadow 前向验证中) = ngwatch_ 前缀; 旧代候选 = 历史
  const isValidating = (s: StrategyConfig) => s.id.startsWith('ngwatch_');
  const isLegacy = (s: StrategyConfig) => /^(ngexp_|ngmine_|mining_)/.test(s.id);

  const sortedStrategies = [...strategies]
    .filter((s) => !hiddenIds.has(s.id))
    .filter((s) => periodFilter === 'all' || (s.holdingPeriod || '10m') === periodFilter)  // 周期筛选，默认10m
    .sort((a, b) => {
      const aActive = isStrategyActiveNow(a, currentRegime) && a.enabled ? 1 : 0;
      const bActive = isStrategyActiveNow(b, currentRegime) && b.enabled ? 1 : 0;
      // 生产运行中 > 验证中 (当前观察名单) > 历史旧代, 同组按胜率
      if (bActive !== aActive) return bActive - aActive;
      const aRank = isValidating(a) ? 1 : isLegacy(a) ? -1 : 0;
      const bRank = isValidating(b) ? 1 : isLegacy(b) ? -1 : 0;
      if (bRank !== aRank) return bRank - aRank;
      return b.historicalWinRate - a.historicalWinRate;
    });

  // 胜率颜色
  const getWinRateColor = (rate: number) => {
    if (rate >= 70) return 'text-green-400';
    if (rate >= 65) return 'text-lime-400';
    if (rate >= 60) return 'text-yellow-400';
    return 'text-orange-400';
  };

  if (loading) {
    return (
      <div className="bg-card border border-border rounded-lg p-4">
        <div className="flex items-center justify-center h-32">
          <RefreshCw className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-card border border-border rounded-lg p-4">
        <div className="flex items-center justify-center h-32 text-bear">
          <span>{error}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-card border border-border rounded-lg overflow-hidden">
      {/* 头部 */}
      <div 
        className="flex items-center justify-between p-4 border-b border-border cursor-pointer hover:bg-muted/50"
        onClick={() => setExpanded(!expanded)}
      >
        <div className="flex items-center gap-3">
          <BarChart3 className="w-5 h-5 text-accent" />
          <h3 className="font-semibold text-foreground">
            {symbol.includes('ETH') ? 'ETH' : 'BTC'} 策略分析表
          </h3>
          {summary && (
            <span className="text-sm text-muted-foreground">
              ({summary.enabled}/{summary.total} 启用 · 平均胜率 {summary.avgWinRate.toFixed(1)}%)
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {/* 周期筛选 */}
          <div 
            className="flex items-center gap-0.5 p-0.5 rounded border border-border bg-muted/30"
            onClick={(e) => e.stopPropagation()}
          >
            {(['all', '3m', '5m', '10m', '15m', '30m'] as const).map(p => (
              <button
                key={p}
                onClick={() => setPeriodFilter(p)}
                className={`px-2 py-0.5 text-xs rounded transition-colors ${
                  periodFilter === p 
                    ? 'bg-accent text-white' 
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {p === 'all' ? '全部' : p.replace('m', '分')}
              </button>
            ))}
          </div>
          
          {/* 筛选开关 */}
          <div 
            className="flex items-center gap-1.5 px-2 py-1 rounded border border-border bg-muted/30"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="text-xs text-muted-foreground">行情</span>
            <Switch
              checked={enableRegimeFilter}
              onCheckedChange={toggleRegimeFilter}
              className="scale-75"
            />
          </div>
          <div 
            className="flex items-center gap-1.5 px-2 py-1 rounded border border-border bg-muted/30"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="text-xs text-muted-foreground">时段</span>
            <Switch
              checked={enableSessionFilter}
              onCheckedChange={toggleSessionFilter}
              className="scale-75"
            />
          </div>
          
          {/* 全部启用/禁用按钮 */}
          <button
            onClick={(e) => { e.stopPropagation(); enableAll(); }}
            disabled={toggleLoading === 'all'}
            className="flex items-center gap-1 px-2 py-1 text-xs bg-green-500/20 text-green-400 rounded hover:bg-green-500/30 disabled:opacity-50"
          >
            <Power className="w-3 h-3" />
            全开
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); disableAll(); }}
            disabled={toggleLoading === 'all'}
            className="flex items-center gap-1 px-2 py-1 text-xs bg-red-500/20 text-red-400 rounded hover:bg-red-500/30 disabled:opacity-50"
          >
            <PowerOff className="w-3 h-3" />
            全关
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); fetchStrategies(); }}
            className="p-1 hover:bg-muted rounded"
          >
            <RefreshCw className="w-4 h-4 text-muted-foreground" />
          </button>
          {expanded ? (
            <ChevronUp className="w-4 h-4 text-muted-foreground" />
          ) : (
            <ChevronDown className="w-4 h-4 text-muted-foreground" />
          )}
        </div>
      </div>

      {/* 表格内容 */}
      {expanded && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50 text-muted-foreground">
                <th className="px-3 py-2 text-left font-medium">开关</th>
                <th className="px-3 py-2 text-left font-medium">策略</th>
                <th className="px-3 py-2 text-center font-medium">方向</th>
                <th className="px-3 py-2 text-center font-medium">周期</th>
                <th className="px-3 py-2 text-center font-medium">历史胜率</th>
                <th className="px-3 py-2 text-center font-medium">历史交易</th>
                <th className="px-3 py-2 text-left font-medium">适用时段</th>
                <th className="px-3 py-2 text-left font-medium">适用行情</th>
                <th className="px-3 py-2 text-center font-medium">实时统计</th>
                <th className="px-3 py-2 text-center font-medium">管理</th>
              </tr>
            </thead>
            <tbody>
              {sortedStrategies.map((strategy) => (
                <tr 
                  key={strategy.id}
                  className={`border-t border-border hover:bg-muted/30 transition-colors ${
                    !strategy.enabled ? 'opacity-50' : ''
                  }`}
                >
                  {/* 开关 */}
                  <td className="px-3 py-2">
                    <Switch
                      checked={strategy.enabled}
                      onCheckedChange={(checked) => toggleStrategy(strategy.id, checked)}
                      disabled={toggleLoading === strategy.id}
                    />
                  </td>
                  
                  {/* 策略名称 + 运行指示 - 点击打开详情面板 */}
                  <td className="px-3 py-2">
                    <div 
                      className="flex items-start gap-2 cursor-pointer hover:opacity-80"
                      onClick={() => {
                        setDetailStrategy(strategy);
                        setShowDetailPanel(true);
                      }}
                    >
                      {/* 运行中的绿色点 */}
                      {isStrategyActiveNow(strategy, currentRegime) && strategy.enabled && (
                        <span className="mt-1 inline-block w-2 h-2 rounded-full bg-green-400 shadow-[0_0_10px_rgba(34,197,94,0.8)]" title="当前运行中" />
                      )}
                      <div className="flex flex-col">
                        <span className="font-medium text-foreground hover:text-accent transition-colors flex items-center gap-1.5">
                          {strategy.name}
                          {isValidating(strategy) && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/15 text-blue-400 whitespace-nowrap" title="观察名单成员: 由独立 shadow 通道做前向纸面验证, 不发真实信号; 进度见因子实验室">
                              验证中
                            </span>
                          )}
                          {isLegacy(strategy) && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-muted text-muted-foreground whitespace-nowrap" title="旧代候选, 已停用">
                              历史
                            </span>
                          )}
                        </span>
                        <span className="text-xs text-muted-foreground truncate max-w-[200px]" title={strategy.description}>
                          {strategy.description}
                        </span>
                      </div>
                    </div>
                  </td>
                  
                  {/* 方向 */}
                  <td className="px-3 py-2 text-center">
                    {strategy.direction === 'long' ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-bull-muted text-bull rounded text-xs font-medium">
                        <TrendingUp className="w-3 h-3" />
                        做多
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-bear-muted text-bear rounded text-xs font-medium">
                        <TrendingDown className="w-3 h-3" />
                        做空
                      </span>
                    )}
                  </td>
                  
                  {/* 周期 */}
                  <td className="px-3 py-2 text-center">
                    <span className="px-1.5 py-0.5 bg-muted rounded text-xs font-mono">
                      {strategy.holdingPeriod?.replace('m', '分') || '10分'}
                    </span>
                  </td>
                  
                  {/* 历史胜率 */}
                  <td className="px-3 py-2 text-center">
                    <span className={`font-mono font-semibold ${getWinRateColor(strategy.historicalWinRate)}`}>
                      {strategy.historicalWinRate}%
                    </span>
                  </td>
                  
                  {/* 历史交易数 */}
                  <td className="px-3 py-2 text-center font-mono text-muted-foreground">
                    {strategy.historicalTrades}
                  </td>
                  
                  {/* 适用时段 */}
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      {strategy.sessions.map(session => {
                        const config = sessionConfig[session];
                        return config ? (
                          <span 
                            key={session}
                            className={`px-1.5 py-0.5 rounded text-xs ${config.color}`}
                          >
                            {config.label}
                          </span>
                        ) : null;
                      })}
                    </div>
                  </td>
                  
                  {/* 适用行情 */}
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      {strategy.regimes.map(regime => {
                        const config = regimeConfig[regime];
                        return config ? (
                          <span 
                            key={regime}
                            className={`px-1.5 py-0.5 rounded text-xs ${config.color}`}
                          >
                            {config.label}
                          </span>
                        ) : null;
                      })}
                    </div>
                  </td>
                  
                  {/* 实时统计：运行期触发信号的胜率 */}
                  <td className="px-3 py-2 text-center">
                    {strategy.stats.totalTrades > 0 ? (
                      <div className="flex flex-col items-center">
                        <span className={`font-mono text-xs ${
                          strategy.stats.winRate >= 60 ? 'text-bull' : 
                          strategy.stats.winRate >= 50 ? 'text-yellow-400' : 'text-bear'
                        }`}>
                          {strategy.stats.winRate.toFixed(1)}%
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {strategy.stats.wins}W/{strategy.stats.losses}L
                        </span>
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">-</span>
                    )}
                  </td>

                  {/* 管理：AI指令 & 删除 */}
                  <td className="px-3 py-2 text-center">
                    <div className="flex items-center justify-center gap-2">
                      <button
                        onClick={() => viewAiInstruction(strategy)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-purple-500/20 text-purple-400 rounded hover:bg-purple-500/30"
                        title="查看 AI 决策指令"
                      >
                        <Brain className="w-3 h-3" />
                        AI指令
                      </button>
                      <button
                        onClick={() => deleteStrategy(strategy.id)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-red-500/20 text-red-400 rounded hover:bg-red-500/30"
                        title="删除策略（前端隐藏并禁用）"
                      >
                        <Trash2 className="w-3 h-3" />
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* 底部统计 */}
      {expanded && summary && (
        <div className="p-3 border-t border-border bg-muted/30">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <div className="flex items-center gap-4">
              <span>
                <strong className="text-foreground">{summary.byDirection.long || 0}</strong> 做多策略
              </span>
              <span>
                <strong className="text-foreground">{summary.byDirection.short || 0}</strong> 做空策略
              </span>
            </div>
            <div className="flex items-center gap-4">
              {Object.entries(summary.bySession).map(([session, count]) => (
                <span key={session}>
                  {sessionConfig[session]?.label || session}: <strong className="text-foreground">{count}</strong>
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* AI 指令弹窗 */}
      {showAiModal && selectedStrategy && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setShowAiModal(false)}>
          <div 
            className="bg-card border border-border rounded-xl shadow-2xl max-w-2xl w-full mx-4 max-h-[80vh] overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            {/* 头部 */}
            <div className="flex items-center justify-between p-4 border-b border-border bg-muted/30">
              <div className="flex items-center gap-3">
                <Brain className="w-5 h-5 text-purple-400" />
                <div>
                  <h3 className="font-semibold text-foreground">{selectedStrategy.name}</h3>
                  <p className="text-xs text-muted-foreground">AI 决策指令</p>
                </div>
              </div>
              <button 
                onClick={() => setShowAiModal(false)}
                className="p-1 hover:bg-muted rounded"
              >
                <X className="w-5 h-5 text-muted-foreground" />
              </button>
            </div>

            {/* 内容 */}
            <div className="p-4 overflow-y-auto max-h-[60vh] space-y-4">
              {aiLoading ? (
                <div className="text-center py-12">
                  <RefreshCw className="w-8 h-8 text-purple-400 mx-auto mb-3 animate-spin" />
                  <p className="text-muted-foreground">AI 正在分析该策略的历史交易...</p>
                  <p className="text-xs text-muted-foreground mt-1">请稍候，首次分析可能需要 10-30 秒</p>
                </div>
              ) : aiInstruction ? (
                <>
                  {/* 总结 */}
                  {aiInstruction.summary && (
                    <div className="bg-muted/30 rounded-lg p-3">
                      <h4 className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-purple-400" />
                        AI 总结
                      </h4>
                      <p className="text-sm text-muted-foreground whitespace-pre-wrap">{aiInstruction.summary}</p>
                    </div>
                  )}

                  {/* 批准条件 */}
                  {aiInstruction.approveConditions?.length > 0 && (
                    <div className="bg-green-500/10 border border-green-500/20 rounded-lg p-3">
                      <h4 className="text-sm font-medium text-green-400 mb-2 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-green-400" />
                        批准条件 (满足则执行)
                      </h4>
                      <ul className="text-sm text-green-300/80 space-y-1">
                        {aiInstruction.approveConditions.map((c, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <span className="text-green-400">✓</span>
                            {c}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* 拒绝条件 */}
                  {aiInstruction.rejectConditions?.length > 0 && (
                    <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3">
                      <h4 className="text-sm font-medium text-red-400 mb-2 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-red-400" />
                        拒绝条件 (满足则不执行)
                      </h4>
                      <ul className="text-sm text-red-300/80 space-y-1">
                        {aiInstruction.rejectConditions.map((c, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <span className="text-red-400">✗</span>
                            {c}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* 成功特征 */}
                  {aiInstruction.winFeatures?.length > 0 && (
                    <div className="bg-blue-500/10 border border-blue-500/20 rounded-lg p-3">
                      <h4 className="text-sm font-medium text-blue-400 mb-2 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-blue-400" />
                        成功交易特征
                      </h4>
                      <ul className="text-sm text-blue-300/80 space-y-1">
                        {aiInstruction.winFeatures.map((f, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <span className="text-blue-400">•</span>
                            {f}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* 失败特征 */}
                  {aiInstruction.lossFeatures?.length > 0 && (
                    <div className="bg-orange-500/10 border border-orange-500/20 rounded-lg p-3">
                      <h4 className="text-sm font-medium text-orange-400 mb-2 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-orange-400" />
                        失败交易特征
                      </h4>
                      <ul className="text-sm text-orange-300/80 space-y-1">
                        {aiInstruction.lossFeatures.map((f, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <span className="text-orange-400">•</span>
                            {f}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-center py-8">
                  <Brain className="w-12 h-12 text-muted-foreground mx-auto mb-3 opacity-50" />
                  <p className="text-muted-foreground">暂无 AI 指令</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    该策略的历史交易数据不足（需要至少 5 笔交易）
                  </p>
                </div>
              )}
            </div>

            {/* 底部 */}
            <div className="p-4 border-t border-border bg-muted/30">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  策略胜率: <span className="text-foreground font-medium">{selectedStrategy.historicalWinRate}%</span>
                  <span className="mx-2">|</span>
                  历史交易: <span className="text-foreground font-medium">{selectedStrategy.historicalTrades}</span>
                </span>
                <button
                  onClick={() => setShowAiModal(false)}
                  className="px-4 py-1.5 bg-accent text-accent-foreground rounded-lg text-sm font-medium hover:bg-accent/90"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 策略详情面板 */}
      {showDetailPanel && detailStrategy && (
        <StrategyDetailPanel
          strategy={detailStrategy}
          onClose={() => {
            setShowDetailPanel(false);
            setDetailStrategy(null);
          }}
        />
      )}
    </div>
  );
}

export default StrategyAnalysisTable;
