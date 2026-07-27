'use client';

import { useState } from 'react';
import { SignalCard } from './SignalCard';
import { SignalHistory } from './SignalHistory';
import { StrategyAnalysisTable } from './StrategyAnalysisTable';
import { BarChart3, X } from 'lucide-react';

interface SignalPanelProps {
  symbol?: string;
}

export function SignalPanel({ symbol }: SignalPanelProps) {
  const displayName = symbol ? symbol.replace('USDT', '') : '全部';
  const [showStrategyTable, setShowStrategyTable] = useState(false);
  
  return (
    <div className="h-full flex flex-col">
      {/* 标题栏 */}
      <div className="flex-shrink-0 px-4 py-2 border-b border-border bg-muted/30 flex items-center justify-between">
        <span className="text-sm font-semibold">{displayName} 信号</span>
        {/* 策略分析按钮 */}
        <button
          onClick={() => setShowStrategyTable(true)}
          className="flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md bg-accent text-accent-foreground hover:bg-accent/90 transition-colors shadow-sm"
        >
          <BarChart3 className="h-3.5 w-3.5" />
          <span>策略分析</span>
        </button>
      </div>

      {/* 当前信号 */}
      <div className="flex-shrink-0 p-3">
        <SignalCard symbol={symbol} />
      </div>

      {/* 信号历史 - 可滚动 */}
      <div className="flex-1 min-h-0 overflow-y-auto border-t border-border">
        <SignalHistory symbol={symbol} />
      </div>
      
      {/* 策略分析表弹窗 */}
      {showStrategyTable && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm flex items-center justify-center z-[100]">
          <div className="bg-card border border-border rounded-lg shadow-xl w-[95vw] max-w-5xl max-h-[90vh] overflow-hidden flex flex-col">
            {/* 弹窗头部 */}
            <div className="flex items-center justify-between p-4 border-b border-border flex-shrink-0">
              <h3 className="font-semibold text-lg">{displayName} 策略分析</h3>
              <button 
                onClick={() => setShowStrategyTable(false)} 
                className="text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            
            {/* 弹窗内容 */}
            <div className="flex-1 overflow-auto">
              <StrategyAnalysisTable symbol={symbol} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
