'use client';

/**
 * 策略详情面板
 * 
 * 功能：
 * - 胜率热力图（类似 GitHub 贡献图）
 * - 年/月切换
 * - 点击日期查看当天交易明细
 * - AI 决策指令
 */

import React, { useEffect, useState, useMemo } from 'react';
import { 
  X, 
  ChevronLeft, 
  ChevronRight, 
  Brain, 
  RefreshCw,
  TrendingUp,
  TrendingDown,
  Calendar,
} from 'lucide-react';
import type { DeepSimStrategy } from '@/lib/api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';
const DEEP_SIM_STORAGE_KEY = 'cryptopulse_deep_sim_strategies';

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

// 交易记录
interface TradeRecord {
  id: string;
  timestamp: number;
  symbol: string;
  direction: 'CALL' | 'PUT';
  entryPrice: number;
  exitPrice?: number;
  result: 'WIN' | 'LOSS' | 'PENDING';
  duration: string;
  session: string;
  strategyId: string;
  marketContext: {
    regime: string;
    rsi: number;
    cvd: number;
  };
}

// 每日统计
interface DayStats {
  date: string; // YYYY-MM-DD
  total: number;
  wins: number;
  losses: number;
  winRate: number;
  trades: TradeRecord[];
}

interface StrategyDetailPanelProps {
  strategy: StrategyConfig;
  onClose: () => void;
}

// 获取胜率对应的颜色
function getWinRateColor(winRate: number, total: number): string {
  if (total === 0) return 'bg-muted/30';
  if (winRate >= 70) return 'bg-green-500';
  if (winRate >= 60) return 'bg-green-400';
  if (winRate >= 50) return 'bg-yellow-400';
  if (winRate >= 40) return 'bg-orange-400';
  return 'bg-red-400';
}

// 获取月份的天数
function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

// 获取月份第一天是星期几
function getFirstDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 1).getDay();
}

const MONTH_NAMES = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
const DAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

export function StrategyDetailPanel({ strategy, onClose }: StrategyDetailPanelProps) {
  // 当前年月
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  
  // 数据状态
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  
  // AI 指令
  const [aiInstruction, setAiInstruction] = useState<{
    lossFeatures: string[];
    winFeatures: string[];
    rejectConditions: string[];
    approveConditions: string[];
    summary: string;
  } | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  // 加载交易数据
  useEffect(() => {
    const loadTrades = async () => {
      setLoading(true);
      try {
        const res = await fetch(`${API_BASE}/api/trades/history?limit=10000&strategyId=${encodeURIComponent(strategy.id)}`);
        const data = await res.json();
        if (data.success && data.trades) {
          setTrades(data.trades);
        }
      } catch (err) {
        console.error('加载交易数据失败:', err);
      } finally {
        setLoading(false);
      }
    };
    loadTrades();
  }, [strategy.id]);

  // 加载 AI 指令
  useEffect(() => {
    const loadAiInstruction = async () => {
      // 先从缓存查找
      try {
        const stored = localStorage.getItem(DEEP_SIM_STORAGE_KEY);
        const list: DeepSimStrategy[] = stored ? JSON.parse(stored) : [];
        const found = list.find(item => item.id === strategy.id || item.composition === strategy.name);
        if (found?.aiInstruction) {
          setAiInstruction(found.aiInstruction);
          return;
        }
      } catch {}
      
      // 如果没有缓存且有足够交易，自动分析
      if (trades.length >= 5) {
        setAiLoading(true);
        try {
          const simTrades = trades.map(t => ({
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
              bbPosition: 'middle',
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
          
          const analysisRes = await fetch(`${API_BASE}/api/deep-sim/analyze-loss-pattern`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trades: simTrades, strategyId: strategy.id }),
          });
          const analysisData = await analysisRes.json();
          
          if (analysisData.success && analysisData.data?.aiAnalysis) {
            const ai = analysisData.data.aiAnalysis;
            setAiInstruction({
              lossFeatures: ai.lossFeatures || [],
              winFeatures: ai.winFeatures || [],
              rejectConditions: ai.rejectConditions || [],
              approveConditions: ai.approveConditions || [],
              summary: ai.summary || '',
            });
          }
        } catch (err) {
          console.error('AI 分析失败:', err);
        } finally {
          setAiLoading(false);
        }
      }
    };
    
    if (!loading && trades.length > 0) {
      loadAiInstruction();
    }
  }, [loading, trades, strategy.id, strategy.name]);

  // 按日期聚合交易数据
  const dailyStats = useMemo(() => {
    const stats: Record<string, DayStats> = {};
    
    for (const trade of trades) {
      if (trade.result === 'PENDING') continue;
      
      const date = new Date(trade.timestamp);
      const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      
      if (!stats[dateStr]) {
        stats[dateStr] = { date: dateStr, total: 0, wins: 0, losses: 0, winRate: 0, trades: [] };
      }
      
      stats[dateStr].total++;
      stats[dateStr].trades.push(trade);
      if (trade.result === 'WIN') stats[dateStr].wins++;
      else stats[dateStr].losses++;
    }
    
    // 计算胜率
    for (const key of Object.keys(stats)) {
      const s = stats[key];
      s.winRate = s.total > 0 ? (s.wins / s.total) * 100 : 0;
    }
    
    return stats;
  }, [trades]);

  // 当前月份的日历数据
  const calendarDays = useMemo(() => {
    const daysInMonth = getDaysInMonth(year, month);
    const firstDay = getFirstDayOfMonth(year, month);
    const days: { day: number; dateStr: string; stats: DayStats | null }[] = [];
    
    // 填充月初空白
    for (let i = 0; i < firstDay; i++) {
      days.push({ day: 0, dateStr: '', stats: null });
    }
    
    // 填充日期
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      days.push({
        day,
        dateStr,
        stats: dailyStats[dateStr] || null,
      });
    }
    
    return days;
  }, [year, month, dailyStats]);

  // 当前月份统计
  const monthStats = useMemo(() => {
    let total = 0, wins = 0, losses = 0;
    const prefix = `${year}-${String(month + 1).padStart(2, '0')}`;
    
    for (const [dateStr, stats] of Object.entries(dailyStats)) {
      if (dateStr.startsWith(prefix)) {
        total += stats.total;
        wins += stats.wins;
        losses += stats.losses;
      }
    }
    
    return {
      total,
      wins,
      losses,
      winRate: total > 0 ? ((wins / total) * 100).toFixed(1) : '0',
    };
  }, [year, month, dailyStats]);

  // 选中日期的交易
  const selectedDayTrades = selectedDate ? dailyStats[selectedDate]?.trades || [] : [];

  // 切换月份
  const prevMonth = () => {
    if (month === 0) {
      setYear(y => y - 1);
      setMonth(11);
    } else {
      setMonth(m => m - 1);
    }
    setSelectedDate(null);
  };

  const nextMonth = () => {
    if (month === 11) {
      setYear(y => y + 1);
      setMonth(0);
    } else {
      setMonth(m => m + 1);
    }
    setSelectedDate(null);
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div 
        className="bg-card border border-border rounded-xl shadow-2xl w-full max-w-4xl mx-4 max-h-[90vh] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between p-4 border-b border-border bg-muted/30">
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${
              strategy.direction === 'long' ? 'bg-bull/20' : 'bg-bear/20'
            }`}>
              {strategy.direction === 'long' ? (
                <TrendingUp className="w-5 h-5 text-bull" />
              ) : (
                <TrendingDown className="w-5 h-5 text-bear" />
              )}
            </div>
            <div>
              <h3 className="font-semibold text-foreground">{strategy.name}</h3>
              <p className="text-xs text-muted-foreground">{strategy.description}</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-muted rounded-lg">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <RefreshCw className="w-8 h-8 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <>
              {/* 热力图日历 */}
              <div className="bg-muted/30 rounded-lg p-4">
                {/* 月份导航 */}
                <div className="flex items-center justify-between mb-4">
                  <button onClick={prevMonth} className="p-1.5 hover:bg-muted rounded">
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <div className="flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-accent" />
                    <span className="font-semibold">{year}年 {MONTH_NAMES[month]}</span>
                    <span className="text-sm text-muted-foreground ml-2">
                      {monthStats.total} 笔 | {monthStats.wins}W/{monthStats.losses}L | 胜率 {monthStats.winRate}%
                    </span>
                  </div>
                  <button onClick={nextMonth} className="p-1.5 hover:bg-muted rounded">
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </div>

                {/* 星期标题 */}
                <div className="grid grid-cols-7 gap-1 mb-2">
                  {DAY_NAMES.map(d => (
                    <div key={d} className="text-center text-xs text-muted-foreground py-1">
                      {d}
                    </div>
                  ))}
                </div>

                {/* 日历格子 */}
                <div className="grid grid-cols-7 gap-1">
                  {calendarDays.map((d, i) => (
                    <div
                      key={i}
                      onClick={() => d.day > 0 && d.stats && setSelectedDate(d.dateStr)}
                      className={`
                        aspect-square rounded-md flex flex-col items-center justify-center text-xs
                        ${d.day === 0 ? '' : d.stats ? 'cursor-pointer hover:ring-2 hover:ring-accent' : 'bg-muted/20'}
                        ${d.stats ? getWinRateColor(d.stats.winRate, d.stats.total) : ''}
                        ${selectedDate === d.dateStr ? 'ring-2 ring-accent' : ''}
                        ${d.stats && d.stats.total > 0 ? 'text-white font-medium' : 'text-muted-foreground'}
                      `}
                      title={d.stats ? `${d.stats.total}笔 | 胜率${d.stats.winRate.toFixed(0)}%` : ''}
                    >
                      {d.day > 0 && (
                        <>
                          <span>{d.day}</span>
                          {d.stats && d.stats.total > 0 && (
                            <span className="text-[10px] opacity-80">{d.stats.total}笔</span>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>

                {/* 图例 */}
                <div className="flex items-center justify-end gap-2 mt-3 text-xs text-muted-foreground">
                  <span>胜率:</span>
                  <div className="flex items-center gap-1">
                    <span className="w-3 h-3 rounded bg-red-400" /> &lt;40%
                    <span className="w-3 h-3 rounded bg-orange-400 ml-2" /> 40-50%
                    <span className="w-3 h-3 rounded bg-yellow-400 ml-2" /> 50-60%
                    <span className="w-3 h-3 rounded bg-green-400 ml-2" /> 60-70%
                    <span className="w-3 h-3 rounded bg-green-500 ml-2" /> &gt;70%
                  </div>
                </div>
              </div>

              {/* 选中日期的交易明细 */}
              {selectedDate && (
                <div className="bg-muted/30 rounded-lg p-4">
                  <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                    <span>{selectedDate} 交易明细</span>
                    <span className="text-sm text-muted-foreground">
                      ({selectedDayTrades.length} 笔)
                    </span>
                  </h4>
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {selectedDayTrades.map(trade => (
                      <div 
                        key={trade.id}
                        className="flex items-center justify-between p-2 bg-card rounded border border-border"
                      >
                        <div className="flex items-center gap-3">
                          <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                            trade.direction === 'CALL' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                          }`}>
                            {trade.direction}
                          </span>
                          <span className="text-sm text-muted-foreground">
                            {new Date(trade.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                          </span>
                          <span className="text-sm font-mono">
                            ${trade.entryPrice.toFixed(2)}
                          </span>
                          {trade.exitPrice && (
                            <>
                              <span className="text-muted-foreground">→</span>
                              <span className="text-sm font-mono">
                                ${trade.exitPrice.toFixed(2)}
                              </span>
                            </>
                          )}
                        </div>
                        <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                          trade.result === 'WIN' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                        }`}>
                          {trade.result === 'WIN' ? '盈利' : '亏损'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* AI 指令 */}
              <div className="bg-muted/30 rounded-lg p-4">
                <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                  <Brain className="w-4 h-4 text-purple-400" />
                  AI 决策指令
                </h4>
                
                {aiLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <RefreshCw className="w-6 h-6 animate-spin text-purple-400" />
                    <span className="ml-2 text-muted-foreground">AI 正在分析...</span>
                  </div>
                ) : aiInstruction ? (
                  <div className="space-y-3">
                    {/* 总结 */}
                    {aiInstruction.summary && (
                      <div className="text-sm text-muted-foreground bg-card p-3 rounded border border-border">
                        {aiInstruction.summary}
                      </div>
                    )}
                    
                    <div className="grid grid-cols-2 gap-3">
                      {/* 批准条件 */}
                      {aiInstruction.approveConditions?.length > 0 && (
                        <div className="bg-green-500/10 border border-green-500/20 rounded p-3">
                          <h5 className="text-xs font-medium text-green-400 mb-2">✓ 批准条件</h5>
                          <ul className="text-xs text-green-300/80 space-y-1">
                            {aiInstruction.approveConditions.map((c, i) => (
                              <li key={i}>• {c}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      
                      {/* 拒绝条件 */}
                      {aiInstruction.rejectConditions?.length > 0 && (
                        <div className="bg-red-500/10 border border-red-500/20 rounded p-3">
                          <h5 className="text-xs font-medium text-red-400 mb-2">✗ 拒绝条件</h5>
                          <ul className="text-xs text-red-300/80 space-y-1">
                            {aiInstruction.rejectConditions.map((c, i) => (
                              <li key={i}>• {c}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-6 text-muted-foreground text-sm">
                    {trades.length < 5 ? '交易数据不足（需要至少 5 笔）' : '暂无 AI 指令'}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* 底部 */}
        <div className="p-4 border-t border-border bg-muted/30">
          <div className="flex items-center justify-between">
            <div className="text-xs text-muted-foreground">
              历史胜率: <span className="text-foreground font-medium">{strategy.historicalWinRate}%</span>
              <span className="mx-2">|</span>
              总交易: <span className="text-foreground font-medium">{strategy.historicalTrades}</span>
              <span className="mx-2">|</span>
              本策略: <span className="text-foreground font-medium">{trades.length}</span> 笔
            </div>
            <button
              onClick={onClose}
              className="px-4 py-1.5 bg-accent text-accent-foreground rounded-lg text-sm font-medium hover:bg-accent/90"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default StrategyDetailPanel;
