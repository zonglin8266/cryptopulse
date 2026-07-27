'use client';

import { useMarketStore } from '@/stores/marketStore';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui';
import { strategyMap, type StrategyType, cn } from '@/lib/utils';
import { Shield, Scale, Flame } from 'lucide-react';

// 策略图标映射
const strategyIcons: Record<StrategyType, typeof Shield> = {
  CONSERVATIVE: Shield,
  BALANCED: Scale,
  AGGRESSIVE: Flame,
};

const strategies: StrategyType[] = ['CONSERVATIVE', 'BALANCED', 'AGGRESSIVE'];

export function StrategySelector() {
  const { activeStrategy, setActiveStrategy } = useMarketStore();

  return (
    <div className="p-4 border-b border-border">
      <div className="flex items-center justify-between mb-3">
        <span className="text-sm font-medium">交易策略</span>
        <span className="text-xs text-muted-foreground">
          {strategyMap[activeStrategy].description}
        </span>
      </div>

      <Tabs
        value={activeStrategy}
        onChange={(v) => setActiveStrategy(v as StrategyType)}
        className="w-full"
      >
        <TabsList className="w-full grid grid-cols-3">
          {strategies.map((strategy) => {
            const Icon = strategyIcons[strategy];
            const config = strategyMap[strategy];
            const isActive = activeStrategy === strategy;

            return (
              <TabsTrigger
                key={strategy}
                value={strategy}
                className={cn(
                  'flex items-center gap-1.5',
                  isActive && strategy === 'CONSERVATIVE' && 'text-bull',
                  isActive && strategy === 'BALANCED' && 'text-accent',
                  isActive && strategy === 'AGGRESSIVE' && 'text-bear'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{config.label}</span>
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>
    </div>
  );
}
