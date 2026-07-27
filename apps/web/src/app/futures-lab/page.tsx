'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Header } from '@/components/layout';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { clsx } from 'clsx';
import {
  Search,
  Save,
  TrendingUp,
  TrendingDown,
  Target,
  RefreshCw,
  Trash2,
  Zap,
  ArrowUpDown,
  ChevronUp,
  ChevronDown,
  BarChart3,
  Activity,
  Clock,
  Percent,
  CheckCircle2,
  FlaskConical,
  Square,
  CheckSquare,
} from 'lucide-react';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// ============================================================
// 类型定义
// ============================================================
interface MiningTrade {
  entryTime: number;
  entryPrice: number;
  side: 'LONG' | 'SHORT';
  exitTime: number;
  exitPrice: number;
  exitReason: 'tp' | 'sl' | 'timeout';
  pnl: number;
  pnlPercent: number;
  duration: number;
}

interface MiningResult {
  composition: string;
  params: Record<string, number>;
  paramsDesc: string;
  metrics: {
    signals: number;
    wins: number;
    losses: number;
    winRate: number;
    profitFactor: number;
    totalPnl: number;
    avgPnl: number;
    maxDrawdown: number;
    sharpeRatio: number;
    avgDuration: number;
    equityCurve: number[];
  };
  trades: MiningTrade[];
}

interface SavedStrategy {
  id: string;
  composition: string;
  paramsDesc: string;
  params: Record<string, number>;
  metrics: MiningResult['metrics'];
  leverage: number;
  tpAtrMultiple: number;
  slAtrMultiple: number;
  enabled: boolean;
  savedAt: number;
}

type SortField = 'totalPnl' | 'winRate' | 'profitFactor' | 'maxDrawdown' | 'signals' | 'sharpeRatio';
type SortDirection = 'asc' | 'desc';

// ============================================================
// 排序配置
// ============================================================
const SORT_OPTIONS: { field: SortField; label: string; icon: React.ComponentType<any> }[] = [
  { field: 'totalPnl', label: '收益', icon: TrendingUp },
  { field: 'winRate', label: '胜率', icon: Percent },
  { field: 'profitFactor', label: '盈亏比', icon: BarChart3 },
  { field: 'maxDrawdown', label: '回撤', icon: TrendingDown },
  { field: 'signals', label: '交易数', icon: Activity },
  { field: 'sharpeRatio', label: 'Sharpe', icon: Target },
];

// ============================================================
// 组件: 资金曲线 (mini)
// ============================================================
function MiniEquityCurve({ data, className }: { data: number[]; className?: string }) {
  if (data.length < 2) return null;
  
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const height = 24;
  const width = 80;
  
  const points = data.map((v, i) => {
    const x = (i / (data.length - 1)) * width;
    const y = height - ((v - min) / range) * height;
    return `${x},${y}`;
  }).join(' ');

  const lastValue = data[data.length - 1];
  const isPositive = lastValue >= 0;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={clsx('h-6 w-20', className)}>
      <polyline
        points={points}
        fill="none"
        stroke={isPositive ? '#22C55E' : '#EF4444'}
        strokeWidth="1.5"
      />
    </svg>
  );
}

// ============================================================
// 组件: 资金曲线 (full)
// ============================================================
function EquityCurve({ data }: { data: number[] }) {
  if (data.length < 2) return <div className="text-muted-foreground text-sm">数据不足</div>;
  
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const height = 120;
  const width = 300;
  
  const points = data.map((v, i) => {
    const x = (i / (data.length - 1)) * width;
    const y = height - ((v - min) / range) * height;
    return `${x},${y}`;
  }).join(' ');

  const lastValue = data[data.length - 1];
  const isPositive = lastValue >= 0;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-32">
      <defs>
        <linearGradient id="equityGradient" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor={isPositive ? '#22C55E' : '#EF4444'} stopOpacity="0.3" />
          <stop offset="100%" stopColor={isPositive ? '#22C55E' : '#EF4444'} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon
        points={`0,${height} ${points} ${width},${height}`}
        fill="url(#equityGradient)"
      />
      <polyline
        points={points}
        fill="none"
        stroke={isPositive ? '#22C55E' : '#EF4444'}
        strokeWidth="2"
      />
    </svg>
  );
}

// ============================================================
// 组件: 指标卡片
// ============================================================
function MetricCard({ 
  label, 
  value, 
  suffix, 
  colorClass,
  icon: Icon 
}: { 
  label: string; 
  value: string | number; 
  suffix?: string;
  colorClass?: string;
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="p-3 rounded-lg bg-muted/50 border border-border/50">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
        {Icon && <Icon className="w-3 h-3" />}
        {label}
      </div>
      <div className={clsx('text-lg font-bold font-mono', colorClass)}>
        {value}{suffix}
      </div>
    </div>
  );
}

// ============================================================
// 组件: 排序按钮
// ============================================================
function SortButton({ 
  field, 
  label, 
  currentSort, 
  currentDirection, 
  onSort 
}: { 
  field: SortField; 
  label: string; 
  currentSort: SortField; 
  currentDirection: SortDirection;
  onSort: (field: SortField) => void;
}) {
  const isActive = currentSort === field;
  
  return (
    <button
      onClick={() => onSort(field)}
      className={clsx(
        'flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-all',
        isActive 
          ? 'bg-accent text-white' 
          : 'bg-muted hover:bg-muted/80 text-muted-foreground'
      )}
    >
      {label}
      {isActive && (
        currentDirection === 'desc' 
          ? <ChevronDown className="w-3 h-3" /> 
          : <ChevronUp className="w-3 h-3" />
      )}
    </button>
  );
}

// ============================================================
// 组件: 策略结果行
// ============================================================
function StrategyRow({ 
  result, 
  isSelected, 
  isChecked,
  onSelect,
  onToggleCheck,
  isSaved
}: { 
  result: MiningResult; 
  isSelected: boolean;
  isChecked: boolean;
  onSelect: () => void;
  onToggleCheck: () => void;
  isSaved: boolean;
}) {
  const { metrics } = result;
  
  return (
    <div
      onClick={onSelect}
      className={clsx(
        'group p-3 rounded-lg border cursor-pointer transition-all',
        isSelected
          ? 'border-accent bg-accent/5 shadow-sm'
          : isChecked
            ? 'border-bull/50 bg-bull/5'
            : 'border-border hover:border-accent/50 hover:bg-muted/30'
      )}
    >
      {/* 第一行: 复选框 + 名称 + 资金曲线 + 收益 */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 min-w-0">
          {/* 复选框 */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleCheck();
            }}
            disabled={isSaved}
            className={clsx(
              'flex-shrink-0 transition-colors',
              isSaved ? 'text-bull' : isChecked ? 'text-accent' : 'text-muted-foreground hover:text-accent'
            )}
          >
            {isSaved ? (
              <CheckCircle2 className="w-4 h-4" />
            ) : isChecked ? (
              <CheckSquare className="w-4 h-4" />
            ) : (
              <Square className="w-4 h-4" />
            )}
          </button>
          <span className="font-medium text-sm truncate" title={result.paramsDesc}>
            {result.paramsDesc}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <MiniEquityCurve data={metrics.equityCurve} />
          <span className={clsx(
            'text-sm font-mono font-semibold min-w-[70px] text-right',
            metrics.totalPnl >= 0 ? 'text-bull' : 'text-bear'
          )}>
            {metrics.totalPnl >= 0 ? '+' : ''}{metrics.totalPnl.toFixed(1)}
          </span>
        </div>
      </div>
      
      {/* 第二行: 指标 */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3 text-xs ml-6">
          <span className={clsx(
            'font-mono',
            metrics.winRate >= 50 ? 'text-bull' : 'text-muted-foreground'
          )}>
            胜率 {metrics.winRate.toFixed(1)}%
          </span>
          <span className="text-muted-foreground">
            盈亏比 {metrics.profitFactor.toFixed(2)}
          </span>
          <span className="text-muted-foreground">
            回撤 {metrics.maxDrawdown.toFixed(1)}%
          </span>
          <span className="text-muted-foreground">
            {metrics.signals} 笔
          </span>
        </div>
        
        {/* 已保存标记 */}
        {isSaved && (
          <span className="text-xs text-bull">已保存</span>
        )}
      </div>
    </div>
  );
}

// ============================================================
// 主组件
// ============================================================
export default function FuturesLabPage() {
  // 配置
  const [timeframe, setTimeframe] = useState<'1m' | '5m' | '15m'>('1m');
  const [days, setDays] = useState(7);
  const [leverage, setLeverage] = useState(10);
  const [tpAtrMultiple, setTpAtrMultiple] = useState(2);
  const [slAtrMultiple, setSlAtrMultiple] = useState(1);
  const [minWinRate, setMinWinRate] = useState(35);
  const [minProfitFactor, setMinProfitFactor] = useState(0.8);
  const [minSignals, setMinSignals] = useState(10);
  
  // 结果
  const [results, setResults] = useState<MiningResult[]>([]);
  const [selectedResult, setSelectedResult] = useState<MiningResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  
  // 排序
  const [sortField, setSortField] = useState<SortField>('totalPnl');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  
  // 已保存策略
  const [savedStrategies, setSavedStrategies] = useState<SavedStrategy[]>([]);
  const [savedCompositions, setSavedCompositions] = useState<Set<string>>(new Set());
  
  // Tab
  const [activeTab, setActiveTab] = useState<'mine' | 'saved'>('mine');
  
  // 多选状态
  const [checkedResults, setCheckedResults] = useState<Set<string>>(new Set());
  const [savingBatch, setSavingBatch] = useState(false);

  // 加载已保存策略
  const loadSavedStrategies = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/futures-lab/saved`);
      const data = await res.json();
      const strategies = data.strategies || [];
      setSavedStrategies(strategies);
      setSavedCompositions(new Set(strategies.map((s: SavedStrategy) => s.composition)));
    } catch (e) {
      console.error('Failed to load saved strategies:', e);
    }
  }, []);

  useEffect(() => {
    loadSavedStrategies();
  }, [loadSavedStrategies]);
  
  // 排序后的结果
  const sortedResults = useMemo(() => {
    const sorted = [...results].sort((a, b) => {
      let aVal: number, bVal: number;
      switch (sortField) {
        case 'totalPnl':
          aVal = a.metrics.totalPnl;
          bVal = b.metrics.totalPnl;
          break;
        case 'winRate':
          aVal = a.metrics.winRate;
          bVal = b.metrics.winRate;
          break;
        case 'profitFactor':
          aVal = a.metrics.profitFactor;
          bVal = b.metrics.profitFactor;
          break;
        case 'maxDrawdown':
          // 回撤越小越好，所以默认升序展示最小的
          aVal = a.metrics.maxDrawdown;
          bVal = b.metrics.maxDrawdown;
          // 回撤特殊处理: desc 应该显示最小回撤在前
          return sortDirection === 'desc' ? aVal - bVal : bVal - aVal;
        case 'signals':
          aVal = a.metrics.signals;
          bVal = b.metrics.signals;
          break;
        case 'sharpeRatio':
          aVal = a.metrics.sharpeRatio;
          bVal = b.metrics.sharpeRatio;
          break;
        default:
          aVal = a.metrics.profitFactor;
          bVal = b.metrics.profitFactor;
      }
      return sortDirection === 'desc' ? bVal - aVal : aVal - bVal;
    });
    return sorted;
  }, [results, sortField, sortDirection]);
  
  // 切换排序
  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(prev => prev === 'desc' ? 'asc' : 'desc');
    } else {
      setSortField(field);
      setSortDirection('desc');
    }
  };

  // 切换选中状态
  const toggleCheck = (composition: string) => {
    setCheckedResults(prev => {
      const next = new Set(prev);
      if (next.has(composition)) {
        next.delete(composition);
      } else {
        next.add(composition);
      }
      return next;
    });
  };
  
  // 全选/取消全选
  const toggleSelectAll = () => {
    const unsavedResults = sortedResults.filter(r => !savedCompositions.has(r.composition));
    if (checkedResults.size === unsavedResults.length) {
      setCheckedResults(new Set());
    } else {
      setCheckedResults(new Set(unsavedResults.map(r => r.composition)));
    }
  };
  
  // 批量保存
  const saveBatch = async () => {
    if (checkedResults.size === 0) return;
    
    setSavingBatch(true);
    const toSave = results.filter(r => checkedResults.has(r.composition) && !savedCompositions.has(r.composition));
    
    for (const result of toSave) {
      try {
        await fetch(`${API_BASE}/api/futures-lab/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            composition: result.composition,
            paramsDesc: result.paramsDesc,
            params: result.params,
            metrics: result.metrics,
            leverage,
            tpAtrMultiple,
            slAtrMultiple,
          }),
        });
      } catch (e) {
        console.error('Save failed:', e);
      }
    }
    
    await loadSavedStrategies();
    setCheckedResults(new Set());
    setSavingBatch(false);
  };

  // 执行自动挖掘
  const runAutoMining = async () => {
    setLoading(true);
    setError(null);
    setResults([]);
    setSelectedResult(null);
    setCheckedResults(new Set());

    // 信号因子 (产生买卖信号)
    const signalFactors = [
      { id: 'PRICE_PUMP_1M', params: { start: 0.5, end: 1.0, step: 0.25 } },
      { id: 'PRICE_DUMP_1M', params: { start: 0.5, end: 1.0, step: 0.25 } },
      { id: 'PRICE_PUMP_3M', params: { start: 1.0, end: 2.0, step: 0.5 } },
      { id: 'PRICE_DUMP_3M', params: { start: 1.0, end: 2.0, step: 0.5 } },
      { id: 'BREAKOUT_HIGH', params: { start: 15, end: 25, step: 10 } },
      { id: 'BREAKOUT_LOW', params: { start: 15, end: 25, step: 10 } },
      { id: 'FAKE_BREAKOUT_HIGH', params: { start: 20, end: 20, step: 1 } },
      { id: 'FAKE_BREAKOUT_LOW', params: { start: 20, end: 20, step: 1 } },
      { id: 'CONSECUTIVE_UP', params: { start: 3, end: 4, step: 1 } },
      { id: 'CONSECUTIVE_DOWN', params: { start: 3, end: 4, step: 1 } },
      { id: 'VOL_CLIMAX_SELL', params: { start: 2, end: 2, step: 1 } },
      { id: 'VOL_CLIMAX_BUY', params: { start: 2, end: 2, step: 1 } },
      { id: 'RSI_OVERSOLD', params: { start: 25, end: 35, step: 5 } },
      { id: 'RSI_OVERBOUGHT', params: { start: 65, end: 75, step: 5 } },
      { id: 'PIN_LONG', params: { start: 2, end: 2, step: 1 } },
      { id: 'PIN_SHORT', params: { start: 2, end: 2, step: 1 } },
      { id: 'BB_UPPER', params: { start: 0, end: 0, step: 1 } },
      { id: 'BB_LOWER', params: { start: 0, end: 0, step: 1 } },
    ];

    // 过滤因子 (条件过滤)
    const filterFactors = [
      { id: 'ATR_HIGH', params: { start: 1.5, end: 1.5, step: 1 } },
      { id: 'ATR_LOW', params: { start: 0.7, end: 0.7, step: 1 } },
      { id: 'VOL_SPIKE', params: { start: 2, end: 2, step: 1 } },
      { id: 'EMA_ABOVE', params: { start: 0, end: 0, step: 1 } },
      { id: 'EMA_BELOW', params: { start: 0, end: 0, step: 1 } },
      { id: 'REGIME_TREND', params: { start: 0, end: 0, step: 1 } },
      { id: 'REGIME_SIDEWAYS', params: { start: 0, end: 0, step: 1 } },
      { id: 'REGIME_VOLATILE', params: { start: 0, end: 0, step: 1 } },
    ];

    // 生成所有多因子组合 (信号因子 x 过滤因子)
    const multiFactorCombos: { id: string; params: { start: number; end: number; step: number } }[][] = [];
    for (const signal of signalFactors) {
      for (const filter of filterFactors) {
        multiFactorCombos.push([signal, filter]);
      }
    }

    const totalTasks = signalFactors.length + multiFactorCombos.length;
    setProgress({ current: 0, total: totalTasks });
    const allResults: MiningResult[] = [];
    let taskIndex = 0;

    try {
      // 1. 单因子挖掘
      for (const factor of signalFactors) {
        taskIndex++;
        setProgress({ current: taskIndex, total: totalTasks });

        const body = {
          symbol: 'BTC-USDT-SWAP',
          timeframe,
          days,
          factors: [factor],
          filters: { minSignals },
          leverage,
          tpAtrMultiple,
          slAtrMultiple,
          target: { minWinRate, minProfitFactor },
        };

        try {
          const res = await fetch(`${API_BASE}/api/futures-lab/mine`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          const data = await res.json();
          if (data.success && data.results) {
            allResults.push(...data.results);
          }
        } catch (e) {
          console.error(`Mining ${factor.id} failed:`, e);
        }
      }

      // 2. 多因子组合挖掘
      for (const combo of multiFactorCombos) {
        taskIndex++;
        setProgress({ current: taskIndex, total: totalTasks });

        const body = {
          symbol: 'BTC-USDT-SWAP',
          timeframe,
          days,
          factors: combo,
          filters: { minSignals: Math.max(5, minSignals - 5) },
          leverage,
          tpAtrMultiple,
          slAtrMultiple,
          target: { minWinRate, minProfitFactor },
        };

        try {
          const res = await fetch(`${API_BASE}/api/futures-lab/mine`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          const data = await res.json();
          if (data.success && data.results) {
            allResults.push(...data.results);
          }
        } catch (e) {
          console.error(`Mining multi-factor failed:`, e);
        }
      }

      setResults(allResults);

      if (allResults.length === 0) {
        setError('未找到符合条件的策略，请降低筛选条件');
      }
    } catch (e) {
      setError(`挖掘失败: ${e}`);
    } finally {
      setLoading(false);
      setProgress({ current: 0, total: 0 });
    }
  };

  // 保存策略
  const saveStrategy = async (result: MiningResult) => {
    try {
      const res = await fetch(`${API_BASE}/api/futures-lab/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          composition: result.composition,
          paramsDesc: result.paramsDesc,
          params: result.params,
          metrics: result.metrics,
          leverage,
          tpAtrMultiple,
          slAtrMultiple,
        }),
      });

      const data = await res.json();
      if (data.success) {
        loadSavedStrategies();
      }
    } catch (e) {
      console.error('Save failed:', e);
    }
  };

  // 删除策略
  const deleteStrategy = async (id: string) => {
    try {
      await fetch(`${API_BASE}/api/futures-lab/saved/${id}`, { method: 'DELETE' });
      loadSavedStrategies();
    } catch (e) {
      console.error('Delete failed:', e);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <Header />
      
      <main className="container mx-auto px-4 py-6 max-w-[1600px]">
        {/* 页面标题 */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold font-display flex items-center gap-2">
              <FlaskConical className="w-6 h-6 text-accent" />
              合约因子实验室
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              自动挖掘高胜率合约交易策略 · 基于 ATR 止盈止损
            </p>
          </div>
          
          {/* Tab 切换 */}
          <div className="flex items-center gap-3">
            <div className="flex bg-muted rounded-lg p-1">
              <button
                onClick={() => setActiveTab('mine')}
                className={clsx(
                  'px-4 py-2 rounded-md text-sm font-medium transition-all',
                  activeTab === 'mine'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Zap className="w-4 h-4 inline mr-1.5" />
                智能挖掘
              </button>
              <button
                onClick={() => setActiveTab('saved')}
                className={clsx(
                  'px-4 py-2 rounded-md text-sm font-medium transition-all',
                  activeTab === 'saved'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Save className="w-4 h-4 inline mr-1.5" />
                已保存 ({savedStrategies.length})
              </button>
            </div>
          </div>
        </div>

        {activeTab === 'mine' ? (
          <div className="space-y-6">
            {/* 顶部: 挖掘配置 */}
            <Card className="p-4">
              <div className="flex items-center gap-6 flex-wrap">
                {/* K线周期 */}
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">K线周期</span>
                  <div className="flex gap-1">
                    {(['1m', '5m', '15m'] as const).map(tf => (
                      <button
                        key={tf}
                        onClick={() => setTimeframe(tf)}
                        className={clsx(
                          'px-3 py-1.5 rounded text-xs font-medium transition',
                          timeframe === tf
                            ? 'bg-accent text-white'
                            : 'bg-muted hover:bg-muted/80'
                        )}
                      >
                        {tf}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="w-px h-6 bg-border" />

                {/* 回测天数 */}
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">回测</span>
                  <input
                    type="number"
                    value={days}
                    onChange={e => setDays(Number(e.target.value))}
                    min={1}
                    max={90}
                    className="w-16 px-2 py-1.5 rounded bg-muted border border-border text-sm text-center"
                  />
                  <span className="text-xs text-muted-foreground">天</span>
                </div>

                {/* 杠杆 */}
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">杠杆</span>
                  <input
                    type="number"
                    value={leverage}
                    onChange={e => setLeverage(Number(e.target.value))}
                    min={1}
                    max={50}
                    className="w-14 px-2 py-1.5 rounded bg-muted border border-border text-sm text-center"
                  />
                  <span className="text-xs text-muted-foreground">x</span>
                </div>

                <div className="w-px h-6 bg-border" />

                {/* TP/SL */}
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">止盈</span>
                  <input
                    type="number"
                    value={tpAtrMultiple}
                    onChange={e => setTpAtrMultiple(Number(e.target.value))}
                    step={0.5}
                    min={0.5}
                    max={5}
                    className="w-14 px-2 py-1.5 rounded bg-muted border border-border text-sm text-center"
                  />
                  <span className="text-xs text-muted-foreground">ATR</span>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">止损</span>
                  <input
                    type="number"
                    value={slAtrMultiple}
                    onChange={e => setSlAtrMultiple(Number(e.target.value))}
                    step={0.5}
                    min={0.3}
                    max={3}
                    className="w-14 px-2 py-1.5 rounded bg-muted border border-border text-sm text-center"
                  />
                  <span className="text-xs text-muted-foreground">ATR</span>
                </div>

                <div className="w-px h-6 bg-border" />

                {/* 筛选条件 */}
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">胜率≥</span>
                  <input
                    type="number"
                    value={minWinRate}
                    onChange={e => setMinWinRate(Number(e.target.value))}
                    min={30}
                    max={80}
                    className="w-14 px-2 py-1.5 rounded bg-muted border border-border text-sm text-center"
                  />
                  <span className="text-xs text-muted-foreground">%</span>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">盈亏比≥</span>
                  <input
                    type="number"
                    value={minProfitFactor}
                    onChange={e => setMinProfitFactor(Number(e.target.value))}
                    step={0.1}
                    min={0.5}
                    max={3}
                    className="w-14 px-2 py-1.5 rounded bg-muted border border-border text-sm text-center"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">信号数≥</span>
                  <input
                    type="number"
                    value={minSignals}
                    onChange={e => setMinSignals(Number(e.target.value))}
                    min={5}
                    max={100}
                    className="w-14 px-2 py-1.5 rounded bg-muted border border-border text-sm text-center"
                  />
                </div>

                {/* 开始挖掘按钮 */}
                <div className="flex-1" />
                <Button
                  variant="primary"
                  onClick={runAutoMining}
                  disabled={loading}
                  className="min-w-[120px]"
                >
                  {loading ? (
                    <>
                      <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                      {progress.current}/{progress.total}
                    </>
                  ) : (
                    <>
                      <Search className="w-4 h-4 mr-2" />
                      开始挖掘
                    </>
                  )}
                </Button>
              </div>

              {/* 进度条 */}
              {loading && (
                <div className="mt-3">
                  <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                    <div 
                      className="h-full bg-accent transition-all duration-300 rounded-full"
                      style={{ width: `${(progress.current / progress.total) * 100}%` }}
                    />
                  </div>
                </div>
              )}

              {error && (
                <div className="mt-3 p-2 rounded bg-bear/10 text-bear text-xs">
                  {error}
                </div>
              )}
            </Card>

            {/* 下方: 结果列表 + 详情 */}
            <div className="flex gap-6">
              {/* 左侧: 结果列表 */}
              <div className="flex-1 min-w-0">
                <Card className="p-4">
                  {/* 头部: 标题 + 排序 */}
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-3">
                      <h3 className="font-semibold">挖掘结果</h3>
                      {results.length > 0 && (
                        <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-full">
                          {results.length} 个策略
                        </span>
                      )}
                    </div>
                    
                    {/* 排序按钮组 */}
                    {results.length > 0 && (
                      <div className="flex items-center gap-1">
                        <ArrowUpDown className="w-3 h-3 text-muted-foreground mr-1" />
                        {SORT_OPTIONS.map(opt => (
                          <SortButton
                            key={opt.field}
                            field={opt.field}
                            label={opt.label}
                            currentSort={sortField}
                            currentDirection={sortDirection}
                            onSort={handleSort}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                  
                  {/* 批量操作栏 */}
                  {results.length > 0 && (
                    <div className="flex items-center justify-between mb-3 pb-3 border-b border-border">
                      <button
                        onClick={toggleSelectAll}
                        className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {checkedResults.size === sortedResults.filter(r => !savedCompositions.has(r.composition)).length && checkedResults.size > 0 ? (
                          <CheckSquare className="w-4 h-4 text-accent" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                        全选未保存
                      </button>
                      
                      {checkedResults.size > 0 && (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={saveBatch}
                          disabled={savingBatch}
                        >
                          {savingBatch ? (
                            <><RefreshCw className="w-3 h-3 mr-1 animate-spin" /> 保存中...</>
                          ) : (
                            <><Save className="w-3 h-3 mr-1" /> 批量保存 ({checkedResults.size})</>
                          )}
                        </Button>
                      )}
                    </div>
                  )}

                  {/* 空状态 */}
                  {results.length === 0 && !loading && (
                    <div className="text-center py-16">
                      <FlaskConical className="w-12 h-12 mx-auto mb-3 text-muted-foreground/30" />
                      <p className="text-muted-foreground">点击“开始挖掘”查找高胜率策略</p>
                      <p className="text-xs text-muted-foreground/70 mt-1">
                        将测试 18 个单因子 + 144 个多因子组合
                      </p>
                    </div>
                  )}

                  {/* 结果列表 */}
                  <div className="space-y-2 max-h-[calc(100vh-400px)] overflow-y-auto pr-1">
                    {sortedResults.map((result, idx) => (
                      <StrategyRow
                        key={idx}
                        result={result}
                        isSelected={selectedResult === result}
                        isChecked={checkedResults.has(result.composition)}
                        onSelect={() => setSelectedResult(result)}
                        onToggleCheck={() => toggleCheck(result.composition)}
                        isSaved={savedCompositions.has(result.composition)}
                      />
                    ))}
                  </div>
                </Card>
              </div>

              {/* 右侧: 详情面板 */}
              <div className="w-80 min-w-[320px]">
                {selectedResult ? (
                  <Card className="p-4 space-y-4 sticky top-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold">策略详情</h3>
                    <Button
                      variant={savedCompositions.has(selectedResult.composition) ? 'secondary' : 'primary'}
                      size="sm"
                      onClick={() => saveStrategy(selectedResult)}
                      disabled={savedCompositions.has(selectedResult.composition)}
                    >
                      {savedCompositions.has(selectedResult.composition) ? (
                        <><CheckCircle2 className="w-4 h-4 mr-1" /> 已保存</>
                      ) : (
                        <><Save className="w-4 h-4 mr-1" /> 保存</>
                      )}
                    </Button>
                  </div>

                  {/* 策略名称 */}
                  <div className="p-3 rounded-lg bg-muted/50 border border-border/50">
                    <div className="font-mono text-xs break-all">{selectedResult.composition}</div>
                    <div className="text-muted-foreground text-xs mt-1">
                      {selectedResult.paramsDesc}
                    </div>
                  </div>

                  {/* 指标卡片 */}
                  <div className="grid grid-cols-2 gap-2">
                    <MetricCard 
                      label="胜率" 
                      value={selectedResult.metrics.winRate.toFixed(1)} 
                      suffix="%"
                      colorClass={selectedResult.metrics.winRate >= 50 ? 'text-bull' : undefined}
                      icon={Percent}
                    />
                    <MetricCard 
                      label="盈亏比" 
                      value={selectedResult.metrics.profitFactor.toFixed(2)}
                      colorClass={selectedResult.metrics.profitFactor >= 1.5 ? 'text-bull' : undefined}
                      icon={BarChart3}
                    />
                    <MetricCard 
                      label="总盈亏" 
                      value={`${selectedResult.metrics.totalPnl >= 0 ? '+' : ''}${selectedResult.metrics.totalPnl.toFixed(1)}`}
                      colorClass={selectedResult.metrics.totalPnl >= 0 ? 'text-bull' : 'text-bear'}
                      icon={TrendingUp}
                    />
                    <MetricCard 
                      label="最大回撤" 
                      value={selectedResult.metrics.maxDrawdown.toFixed(1)} 
                      suffix="%"
                      colorClass="text-bear"
                      icon={TrendingDown}
                    />
                    <MetricCard 
                      label="Sharpe" 
                      value={selectedResult.metrics.sharpeRatio.toFixed(2)}
                      icon={Target}
                    />
                    <MetricCard 
                      label="平均持仓" 
                      value={selectedResult.metrics.avgDuration.toFixed(0)} 
                      suffix="分钟"
                      icon={Clock}
                    />
                  </div>

                  {/* 资金曲线 */}
                  <div>
                    <h4 className="text-xs font-medium text-muted-foreground mb-2">资金曲线</h4>
                    <EquityCurve data={selectedResult.metrics.equityCurve} />
                  </div>

                  {/* 交易列表 */}
                  <div>
                    <h4 className="text-xs font-medium text-muted-foreground mb-2">
                      最近交易 ({selectedResult.trades.length})
                    </h4>
                    <div className="max-h-40 overflow-y-auto space-y-1">
                      {selectedResult.trades.slice(-15).reverse().map((trade, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between text-xs p-2 rounded bg-muted/30"
                        >
                          <div className="flex items-center gap-2">
                            {trade.side === 'LONG' ? (
                              <TrendingUp className="w-3 h-3 text-bull" />
                            ) : (
                              <TrendingDown className="w-3 h-3 text-bear" />
                            )}
                            <span className="text-muted-foreground">
                              {new Date(trade.entryTime).toLocaleString('zh-CN', {
                                month: 'numeric',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className={clsx(
                              'text-[10px] px-1 rounded',
                              trade.exitReason === 'tp' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                            )}>
                              {trade.exitReason.toUpperCase()}
                            </span>
                            <span className={clsx(
                              'font-mono',
                              trade.pnl >= 0 ? 'text-bull' : 'text-bear'
                            )}>
                              {trade.pnl >= 0 ? '+' : ''}{trade.pnl.toFixed(1)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </Card>
              ) : (
                <Card className="p-4 flex items-center justify-center h-80">
                  <div className="text-center text-muted-foreground">
                    <Target className="w-10 h-10 mx-auto mb-2 opacity-30" />
                    <p className="text-sm">选择策略查看详情</p>
                  </div>
                </Card>
              )}
              </div>
            </div>
          </div>
        ) : (
          /* 已保存策略 Tab */
          <SavedStrategiesPanel
            strategies={savedStrategies}
            onDelete={deleteStrategy}
            onRefresh={loadSavedStrategies}
          />
        )}
      </main>
    </div>
  );
}

// ============================================================
// 已保存策略面板
// ============================================================
function SavedStrategiesPanel({
  strategies,
  onDelete,
  onRefresh,
}: {
  strategies: SavedStrategy[];
  onDelete: (id: string) => void;
  onRefresh: () => void;
}) {
  const [sortField, setSortField] = useState<SortField>('totalPnl');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  
  const sortedStrategies = useMemo(() => {
    return [...strategies].sort((a, b) => {
      const aMetrics = a.metrics || { totalPnl: 0, winRate: 0, profitFactor: 0, maxDrawdown: 0, signals: 0, sharpeRatio: 0 };
      const bMetrics = b.metrics || { totalPnl: 0, winRate: 0, profitFactor: 0, maxDrawdown: 0, signals: 0, sharpeRatio: 0 };
      
      let aVal: number, bVal: number;
      switch (sortField) {
        case 'totalPnl':
          aVal = aMetrics.totalPnl;
          bVal = bMetrics.totalPnl;
          break;
        case 'winRate':
          aVal = aMetrics.winRate;
          bVal = bMetrics.winRate;
          break;
        case 'profitFactor':
          aVal = aMetrics.profitFactor;
          bVal = bMetrics.profitFactor;
          break;
        case 'maxDrawdown':
          aVal = aMetrics.maxDrawdown;
          bVal = bMetrics.maxDrawdown;
          return sortDirection === 'desc' ? aVal - bVal : bVal - aVal;
        case 'signals':
          aVal = aMetrics.signals;
          bVal = bMetrics.signals;
          break;
        case 'sharpeRatio':
          aVal = aMetrics.sharpeRatio;
          bVal = bMetrics.sharpeRatio;
          break;
        default:
          aVal = aMetrics.profitFactor;
          bVal = bMetrics.profitFactor;
      }
      return sortDirection === 'desc' ? bVal - aVal : aVal - bVal;
    });
  }, [strategies, sortField, sortDirection]);
  
  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(prev => prev === 'desc' ? 'asc' : 'desc');
    } else {
      setSortField(field);
      setSortDirection('desc');
    }
  };

  return (
    <Card className="p-6">
      {/* 头部 */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <h3 className="font-semibold text-lg">已保存策略</h3>
          <span className="text-xs text-muted-foreground bg-muted px-2 py-1 rounded-full">
            {strategies.length} 个
          </span>
        </div>
        
        <div className="flex items-center gap-3">
          {/* 排序 */}
          {strategies.length > 0 && (
            <div className="flex items-center gap-1">
              <ArrowUpDown className="w-3 h-3 text-muted-foreground mr-1" />
              {SORT_OPTIONS.map(opt => (
                <SortButton
                  key={opt.field}
                  field={opt.field}
                  label={opt.label}
                  currentSort={sortField}
                  currentDirection={sortDirection}
                  onSort={handleSort}
                />
              ))}
            </div>
          )}
          
          <Button variant="outline" size="sm" onClick={onRefresh}>
            <RefreshCw className="w-4 h-4 mr-1" />
            刷新
          </Button>
        </div>
      </div>
      
      {strategies.length === 0 ? (
        <div className="text-center py-16">
          <Save className="w-12 h-12 mx-auto mb-3 text-muted-foreground/30" />
          <p className="text-muted-foreground">暂无保存的策略</p>
          <p className="text-xs text-muted-foreground/70 mt-1">
            在智能挖掘中保存策略后会显示在这里
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {sortedStrategies.map(strategy => {
            const metrics = strategy.metrics || {};
            return (
              <div
                key={strategy.id}
                className="p-4 rounded-lg border border-border hover:border-accent/50 transition-all bg-card"
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                    {/* 策略名称 */}
                    <div className="font-medium text-sm truncate" title={strategy.paramsDesc || strategy.composition}>
                      {strategy.paramsDesc || strategy.composition}
                    </div>
                    
                    {/* 指标 */}
                    <div className="flex items-center gap-4 mt-2 text-xs">
                      <span className={clsx(
                        'font-mono',
                        (metrics.winRate || 0) >= 50 ? 'text-bull' : 'text-muted-foreground'
                      )}>
                        胜率 {(metrics.winRate || 0).toFixed(1)}%
                      </span>
                      <span className="text-muted-foreground">
                        盈亏比 {(metrics.profitFactor || 0).toFixed(2)}
                      </span>
                      <span className={clsx(
                        'font-mono',
                        (metrics.totalPnl || 0) >= 0 ? 'text-bull' : 'text-bear'
                      )}>
                        {(metrics.totalPnl || 0) >= 0 ? '+' : ''}{(metrics.totalPnl || 0).toFixed(1)} USDT
                      </span>
                      <span className="text-bear">
                        回撤 {(metrics.maxDrawdown || 0).toFixed(1)}%
                      </span>
                      <span className="text-muted-foreground">
                        {metrics.signals || 0} 笔
                      </span>
                    </div>
                    
                    {/* 配置信息 */}
                    <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                      <span className="bg-muted px-1.5 py-0.5 rounded">{strategy.leverage}x 杠杆</span>
                      <span className="bg-muted px-1.5 py-0.5 rounded">TP {strategy.tpAtrMultiple}×ATR</span>
                      <span className="bg-muted px-1.5 py-0.5 rounded">SL {strategy.slAtrMultiple}×ATR</span>
                      <span>保存于 {new Date(strategy.savedAt).toLocaleDateString('zh-CN')}</span>
                    </div>
                  </div>
                  
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onDelete(strategy.id)}
                    className="text-muted-foreground hover:text-bear"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
