'use client';

import { useMarketStore } from '@/stores/marketStore';
import { cn } from '@/lib/utils';
import { Clock } from 'lucide-react';

const expiryOptions = [
  { value: 10, label: '10分钟' },
  { value: 30, label: '30分钟' },
];

export function OptionExpirySelector() {
  const { optionExpiry, setOptionExpiry } = useMarketStore();

  return (
    <div className="flex items-center gap-2">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Clock className="h-3.5 w-3.5" />
        <span>持仓时间:</span>
      </div>
      <div className="flex items-center gap-1 p-1 bg-muted rounded-lg">
        {expiryOptions.map((option) => (
          <button
            key={option.value}
            onClick={() => setOptionExpiry(option.value)}
            className={cn(
              'px-2 py-1 text-xs font-medium rounded transition-all',
              optionExpiry === option.value
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:text-foreground hover:bg-card/50'
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
