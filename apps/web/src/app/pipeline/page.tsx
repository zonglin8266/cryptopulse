'use client';

/** 策略工厂小程序
 *  数据: newguess recorder 只读 API (8787); 有意不提供任何写操作 —
 *  挖掘和调度走后端/CLI, 本页只呈现新生命周期和审计证据。 */
import React from 'react';
import { Header } from '@/components/layout';
import { Discipline } from './ui';
import LifecycleView from './LifecycleView';
import MiningView from './MiningView';
import LedgerView from './LedgerView';
import StrategyView from './StrategyView';
import ReportsView from './ReportsView';
import { SignalHistoryTable } from '@/components/trading';

const TABS = ['策略工厂', '挖掘代际', '前向账本', '验证记录', '策略库', '报告库'] as const;

export default function PipelinePage() {
  const [tab, setTab] = React.useState<(typeof TABS)[number]>('策略工厂');
  const [focusId, setFocusId] = React.useState<string | null>(null);

  /** 任何标签页点到某个策略 → 跳到进度卡并展开它 */
  const inspect = React.useCallback((strategyId: string) => {
    setFocusId(strategyId);
    setTab('策略工厂');
  }, []);

  return (
    <div className="min-h-screen bg-gray-950 text-gray-200">
      <Header />
      <div className="max-w-6xl mx-auto p-6">
        <div className="flex items-baseline gap-3 mb-1">
          <h1 className="text-xl font-bold">策略工厂</h1>
          <span className="text-xs text-gray-500">
            慢挖掘 · 快调度 · 5 笔健康检查
          </span>
        </div>
        <div className="flex gap-1 my-4 border-b border-gray-800">
          {TABS.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 text-sm rounded-t ${
                tab === t
                  ? 'bg-gray-900 text-gray-100 border border-gray-800 border-b-0'
                  : 'text-gray-500 hover:text-gray-300'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        {tab === '策略工厂' && <LifecycleView focusId={focusId} />}
        {tab === '挖掘代际' && <MiningView onInspect={inspect} />}
        {tab === '前向账本' && <LedgerView onInspect={inspect} />}
        {tab === '验证记录' && (
          <div className="bg-card border border-border rounded-lg overflow-hidden">
            <div className="px-4 pt-3 text-xs text-gray-500">
              验证单从首页正式记录中分离；新样本按 shadow/paper、PROBE、
              ACTIVE_SMALL、ACTIVE_CORE 分层归账。
            </div>
            <SignalHistoryTable variant="validation" />
          </div>
        )}
        {tab === '策略库' && <StrategyView onInspect={inspect} />}
        {tab === '报告库' && <ReportsView />}
        <Discipline />
      </div>
    </div>
  );
}
