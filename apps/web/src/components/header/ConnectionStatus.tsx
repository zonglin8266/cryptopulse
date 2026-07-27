'use client';

import { useMarketStore } from '@/stores/marketStore';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/utils';
import { Wifi, WifiOff } from 'lucide-react';

export function ConnectionStatus() {
  const isConnected = useMarketStore((s) => s.isConnected);

  return (
    <Badge
      variant={isConnected ? 'live' : 'danger'}
      className={cn(
        'gap-1.5',
        !isConnected && 'animate-urgent-pulse'
      )}
    >
      {isConnected ? (
        <>
          <Wifi className="h-3 w-3" />
          <span>实时</span>
        </>
      ) : (
        <>
          <WifiOff className="h-3 w-3" />
          <span>断开</span>
        </>
      )}
    </Badge>
  );
}
