'use client';

import { useMarketStore } from '@/stores/marketStore';
import { Card, Progress } from '@/components/ui';
import { cn } from '@/lib/utils';
import { 
  TrendingUp, 
  TrendingDown, 
  Activity,
  Trophy,
  Target,
  Flame,
  BarChart3,
  Calendar
} from 'lucide-react';

interface StatCardProps {
  label: string;
  value: string | number;
  icon: typeof Activity;
  variant?: 'default' | 'bull' | 'bear' | 'accent';
  subValue?: string;
}

function StatCard({ label, value, icon: Icon, variant = 'default', subValue }: StatCardProps) {
  const variantColors = {
    default: 'text-foreground',
    bull: 'text-bull',
    bear: 'text-bear',
    accent: 'text-accent',
  };

  return (
    <div className="bg-muted/30 rounded-lg p-3">
      <div className="flex items-center gap-2 mb-1">
        <Icon className={cn('h-4 w-4', variant === 'default' ? 'text-muted-foreground' : variantColors[variant])} />
        <span className="text-xs text-muted-foreground">{label}</span>
      </div>
      <div className="flex items-baseline gap-2">
        <span className={cn('text-xl font-bold font-mono', variantColors[variant])}>
          {value}
        </span>
        {subValue && (
          <span className="text-xs text-muted-foreground">{subValue}</span>
        )}
      </div>
    </div>
  );
}

export function BacktestStatsPanel() {
  const backtestStats = useMarketStore((s) => s.backtestStats);
  const signalHistory = useMarketStore((s) => s.signalHistory);

  // 计算实时统计
  const completedSignals = signalHistory.filter(s => s.result && s.result !== 'pending');
  const wins = completedSignals.filter(s => s.result === 'win').length;
  const losses = completedSignals.filter(s => s.result === 'loss').length;
  const realWinRate = completedSignals.length > 0 
    ? ((wins / completedSignals.length) * 100).toFixed(1) 
    : '0.0';

  // 连胜/连亏计算
  let streak = 0;
  let streakType: 'win' | 'loss' | null = null;
  for (const signal of completedSignals) {
    if (signal.result === 'win') {
      if (streakType === 'win') streak++;
      else { streak = 1; streakType = 'win'; }
    } else if (signal.result === 'loss') {
      if (streakType === 'loss') streak--;
      else { streak = -1; streakType = 'loss'; }
    }
    if (streakType && signal.result !== streakType) break;
  }

  // 使用后端数据或计算的数据
  const stats = {
    ...backtestStats,
    winRate: parseFloat(realWinRate) || backtestStats.winRate,
    winCount: wins || backtestStats.winCount,
    lossCount: losses || backtestStats.lossCount,
    totalSignals: signalHistory.length || backtestStats.totalSignals,
    streak: streak || backtestStats.streak,
  };

  return (
    <Card className="p-4">
      {/* 标题 */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-accent/10 flex items-center justify-center">
            <BarChart3 className="h-4 w-4 text-accent" />
          </div>
          <div>
            <h3 className="text-sm font-semibold">交易统计</h3>
            <p className="text-xs text-muted-foreground">实时追踪</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Calendar className="h-3 w-3 text-muted-foreground" />
          <span className="text-xs text-muted-foreground">今日</span>
        </div>
      </div>

      {/* 胜率大展示 */}
      <div className="bg-muted/50 rounded-lg p-4 mb-4 text-center">
        <p className="text-xs text-muted-foreground mb-1">胜率</p>
        <div className="flex items-center justify-center gap-2">
          <span className={cn(
            'text-4xl font-bold font-mono',
            stats.winRate >= 55 ? 'text-bull' : stats.winRate < 45 ? 'text-bear' : 'text-foreground'
          )}>
            {stats.winRate.toFixed(1)}%
          </span>
          {stats.winRate >= 55 && <TrendingUp className="h-6 w-6 text-bull" />}
          {stats.winRate < 45 && <TrendingDown className="h-6 w-6 text-bear" />}
        </div>
        <div className="mt-2">
          <Progress 
            value={stats.winRate} 
            variant={stats.winRate >= 55 ? 'bull' : stats.winRate < 45 ? 'bear' : 'default'}
            size="md"
          />
        </div>
        <p className="text-xs text-muted-foreground mt-2">
          {stats.winCount} 盈 / {stats.lossCount} 亏 (共 {stats.totalSignals} 信号)
        </p>
      </div>

      {/* 统计网格 */}
      <div className="grid grid-cols-2 gap-3 mb-4">
        <StatCard 
          label="盈利信号" 
          value={stats.winCount} 
          icon={Trophy}
          variant="bull"
        />
        <StatCard 
          label="亏损信号" 
          value={stats.lossCount} 
          icon={Target}
          variant="bear"
        />
        <StatCard 
          label="平均盈利" 
          value={stats.avgWin > 0 ? `+${stats.avgWin.toFixed(1)}%` : '-'}
          icon={TrendingUp}
          variant="bull"
        />
        <StatCard 
          label="平均亏损" 
          value={stats.avgLoss > 0 ? `-${stats.avgLoss.toFixed(1)}%` : '-'}
          icon={TrendingDown}
          variant="bear"
        />
      </div>

      {/* 连胜/连亏 */}
      <div className="bg-muted/30 rounded-lg p-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Flame className={cn(
              'h-4 w-4',
              stats.streak > 0 ? 'text-bull' : stats.streak < 0 ? 'text-bear' : 'text-muted-foreground'
            )} />
            <span className="text-sm">
              {stats.streak > 0 ? '连胜' : stats.streak < 0 ? '连亏' : '无连续'}
            </span>
          </div>
          <span className={cn(
            'text-lg font-bold font-mono',
            stats.streak > 0 ? 'text-bull' : stats.streak < 0 ? 'text-bear' : 'text-muted-foreground'
          )}>
            {Math.abs(stats.streak)}
          </span>
        </div>
      </div>

      {/* 盈亏比 */}
      {stats.profitFactor > 0 && (
        <div className="mt-3 flex items-center justify-between text-sm">
          <span className="text-muted-foreground">盈亏比</span>
          <span className={cn(
            'font-mono font-medium',
            stats.profitFactor > 1 ? 'text-bull' : 'text-bear'
          )}>
            {stats.profitFactor.toFixed(2)}
          </span>
        </div>
      )}
    </Card>
  );
}
