'use client';

import { useMarketStore } from '@/stores/marketStore';
import { Select, type SelectOption } from '@/components/ui';

const symbolOptions: SelectOption[] = [
  { value: 'BTCUSDT', label: 'BTC/USDT' },
  { value: 'ETHUSDT', label: 'ETH/USDT' },
];

export function SymbolSelector() {
  const { symbol, setSymbol } = useMarketStore();

  return (
    <Select
      options={symbolOptions}
      value={symbol}
      onChange={setSymbol}
      className="w-32"
    />
  );
}
