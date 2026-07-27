'use client';

import { useState, useEffect } from 'react';
import { useMarketStore } from '@/stores/marketStore';
import { Card } from '@/components/ui';
import { cn, formatPrice } from '@/lib/utils';
import { 
  Brain, 
  TrendingUp, 
  TrendingDown, 
  Minus, 
  RefreshCw,
  Target,
  Shield,
  Zap
} from 'lucide-react';

// 趋势图标映射
const trendIcons = {
  bullish: TrendingUp,
  bearish: TrendingDown,
  sideways: Minus,
};

const trendColors = {
  bullish: 'text-bull',
  bearish: 'text-bear',
  sideways: 'text-muted-foreground',
};

export function AIAnalysisPanel() {
  const aiAnalysis = useMarketStore((s) => s.aiAnalysis);
  const marketRegime = useMarketStore((s) => s.marketRegime);
  const [updatedTime, setUpdatedTime] = useState<string>('');

  // 模拟数据（实际应从后端获取）
  const analysis = aiAnalysis || {
    regime: marketRegime,
    confidence: 85,
    summary: '市场当前处于横盘整理阶段，波动率较低。建议等待明确突破信号。',
    trend1h: 'sideways',
    trend4h: 'sideways',
    keyLevels: {
      support: [89500, 88000],
      resistance: [92000, 94500],
    },
    recommendation: '观望为主，等待突破方向确认',
    updatedAt: Date.now() - 300000,
  };

  // 在客户端更新时间显示，避免 hydration 错误
  useEffect(() => {
    setUpdatedTime(new Date(analysis.updatedAt).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }));
  }, [analysis.updatedAt]);

  const Trend1hIcon = trendIcons[analysis.trend1h as keyof typeof trendIcons] || Minus;
  const Trend4hIcon = trendIcons[analysis.trend4h as keyof typeof trendIcons] || Minus;

  return (
    <Card className="p-4">
      {/* 标题 */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-accent/10 flex items-center justify-center">
            <Brain className="h-4 w-4 text-accent" />
          </div>
          <div>
            <h3 className="text-sm font-semibold">AI 市场分析</h3>
            <p className="text-xs text-muted-foreground">DeepSeek V3</p>
          </div>
        </div>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <RefreshCw className="h-3 w-3" />
          <span>{updatedTime || '--:--:--'}</span>
        </div>
      </div>

      {/* 市场状态 */}
      <div className="bg-muted/50 rounded-lg p-3 mb-4">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs text-muted-foreground">市场状态</span>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold">{analysis.regime}</span>
            <span className="text-xs px-1.5 py-0.5 bg-accent/20 text-accent rounded">
              {analysis.confidence}%
            </span>
          </div>
        </div>
        <p className="text-sm text-muted-foreground leading-relaxed">
          {analysis.summary}
        </p>
      </div>

      {/* 多周期趋势 */}
      <div className="grid grid-cols-2 gap-3 mb-4">
        <div className="bg-muted/30 rounded-lg p-3">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs text-muted-foreground">1H 趋势</span>
          </div>
          <div className="flex items-center gap-2">
            <Trend1hIcon className={cn('h-4 w-4', trendColors[analysis.trend1h as keyof typeof trendColors])} />
            <span className={cn('text-sm font-medium capitalize', trendColors[analysis.trend1h as keyof typeof trendColors])}>
              {analysis.trend1h === 'bullish' ? '看涨' : analysis.trend1h === 'bearish' ? '看跌' : '横盘'}
            </span>
          </div>
        </div>
        <div className="bg-muted/30 rounded-lg p-3">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs text-muted-foreground">4H 趋势</span>
          </div>
          <div className="flex items-center gap-2">
            <Trend4hIcon className={cn('h-4 w-4', trendColors[analysis.trend4h as keyof typeof trendColors])} />
            <span className={cn('text-sm font-medium capitalize', trendColors[analysis.trend4h as keyof typeof trendColors])}>
              {analysis.trend4h === 'bullish' ? '看涨' : analysis.trend4h === 'bearish' ? '看跌' : '横盘'}
            </span>
          </div>
        </div>
      </div>

      {/* 关键价位 */}
      <div className="mb-4">
        <h4 className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1">
          <Target className="h-3 w-3" />
          关键价位
        </h4>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <p className="text-xs text-muted-foreground mb-1">阻力位</p>
            <div className="space-y-1">
              {analysis.keyLevels.resistance.map((level, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Shield className="h-3 w-3 text-bear" />
                  <span className="text-sm font-mono text-bear">{formatPrice(level)}</span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground mb-1">支撑位</p>
            <div className="space-y-1">
              {analysis.keyLevels.support.map((level, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Shield className="h-3 w-3 text-bull" />
                  <span className="text-sm font-mono text-bull">{formatPrice(level)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* AI 建议 */}
      <div className="bg-accent/5 border border-accent/20 rounded-lg p-3">
        <div className="flex items-center gap-2 mb-1">
          <Zap className="h-3.5 w-3.5 text-accent" />
          <span className="text-xs font-medium text-accent">AI 建议</span>
        </div>
        <p className="text-sm">{analysis.recommendation}</p>
      </div>
    </Card>
  );
}
