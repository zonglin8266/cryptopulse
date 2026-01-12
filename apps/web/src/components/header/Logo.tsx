'use client';

import { Bitcoin } from 'lucide-react';

export function Logo() {
  return (
    <div className="flex items-center gap-2">
      {/* Logo 图标 */}
      <div className="w-9 h-9 rounded-lg gradient-primary flex items-center justify-center">
        <Bitcoin className="h-5 w-5 text-white" />
      </div>
      {/* 品牌名称 */}
      <div className="flex flex-col">
        <span className="font-display text-xl font-bold tracking-tight gradient-text">
          BTCguess
        </span>
        <span className="text-[10px] text-muted-foreground -mt-0.5">
          二元期权智能预测
        </span>
      </div>
    </div>
  );
}
