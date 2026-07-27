'use client';

import { Header, RegimeBar } from '@/components/layout';
import { SymbolChartPanel } from '@/components/charts';
import { OptionExpirySelector, SignalHistoryTable, CollapsibleSignal, VisualIndicators } from '@/components/trading';
import { useMarketData } from '@/hooks';

export default function Home() {
  // 连接后端 WebSocket 获取信号
  useMarketData();

  return (
    <div className="min-h-screen bg-background">
      {/* 顶部 Header - 固定 */}
      <div className="sticky top-0 z-50">
        <Header />
        <RegimeBar />
      </div>

      {/* 主内容 */}
      <main className="container mx-auto px-4 py-4 max-w-[1920px]">
        {/* 工具栏: 持仓时间 */}
        <div className="flex items-center mb-4">
          <OptionExpirySelector />
        </div>

        {/* 双币种独立区域 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
          {/* BTC 区域 */}
          <div className="flex flex-col gap-3">
            {/* BTC 信号 - 放在图表上方，默认收起 */}
            <CollapsibleSignal symbol="BTCUSDT" />
            {/* BTC 图表 */}
            <div style={{ height: '450px' }}>
              <SymbolChartPanel symbol="BTCUSDT" />
            </div>
            {/* BTC 技术指标 - 可视化版本 */}
            <VisualIndicators symbol="BTCUSDT" />
          </div>

          {/* ETH 区域 */}
          <div className="flex flex-col gap-3">
            {/* ETH 信号 - 放在图表上方，默认收起 */}
            <CollapsibleSignal symbol="ETHUSDT" />
            {/* ETH 图表 */}
            <div style={{ height: '450px' }}>
              <SymbolChartPanel symbol="ETHUSDT" />
            </div>
            {/* ETH 技术指标 - 可视化版本 */}
            <VisualIndicators symbol="ETHUSDT" />
          </div>
        </div>

        {/* 信号历史记录表格 */}
        <div className="bg-card border border-border rounded-lg overflow-hidden">
          <SignalHistoryTable />
        </div>
      </main>
    </div>
  );
}
