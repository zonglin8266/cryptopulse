'use client';

/**
 * 策略分析表组件
 * 
 * 显示所有策略的详细信息，包括:
 * - 策略名称和描述
 * - 方向 (多/空)
 * - 适用时段
 * - 适用行情
 * - 历史胜率
 * - 开关控制
 */

import React, { useEffect, useState, useCallback } from 'react';
import { Switch } from '@/components/ui/switch';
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
} from 'lucide-react';

// 策略配置类型
interface StrategyConfig {
  id: string;
  name: string;
  description: string;
  direction: 'long' | 'short';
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

// API 基础 URL
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// 时段配置
const sessionConfig: Record<string, { label: string; color: string }> = {
  asia: { label: '亚盘', color: 'bg-yellow-500/20 text-yellow-400' },
  europe: { label: '欧盘', color: 'bg-blue-500/20 text-blue-400' },
  us: { label: '美盘', color: 'bg-green-500/20 text-green-400' },
  late: { label: '晚盘', color: 'bg-purple-500/20 text-purple-400' },
};

// 行情配置
const regimeConfig: Record<string, { label: string; color: string }> = {
  BULLISH: { label: '牛市', color: 'bg-green-500/20 text-green-400' },
  BEARISH: { label: '熊市', color: 'bg-red-500/20 text-red-400' },
  SIDEWAYS: { label: '震荡', color: 'bg-gray-500/20 text-gray-400' },
  VOLATILE: { label: '波动', color: 'bg-orange-500/20 text-orange-400' },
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

  // 按胜率排序
  const sortedStrategies = [...strategies].sort((a, b) => b.historicalWinRate - a.historicalWinRate);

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
                <th className="px-3 py-2 text-center font-medium">历史胜率</th>
                <th className="px-3 py-2 text-center font-medium">历史交易</th>
                <th className="px-3 py-2 text-left font-medium">适用时段</th>
                <th className="px-3 py-2 text-left font-medium">适用行情</th>
                <th className="px-3 py-2 text-center font-medium">实时统计</th>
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
                  
                  {/* 策略名称 */}
                  <td className="px-3 py-2">
                    <div className="flex flex-col">
                      <span className="font-medium text-foreground">{strategy.name}</span>
                      <span className="text-xs text-muted-foreground truncate max-w-[200px]" title={strategy.description}>
                        {strategy.description}
                      </span>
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
                  
                  {/* 实时统计 */}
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
    </div>
  );
}

export default StrategyAnalysisTable;
