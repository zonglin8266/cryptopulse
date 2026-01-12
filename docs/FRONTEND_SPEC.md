# CryptoPulse V3 - 前端页面整体策划

> 基于设计系统的完整前端实现规划

## 目录

1. [项目概述](#项目概述)
2. [页面结构](#页面结构)
3. [核心功能模块](#核心功能模块)
4. [组件清单](#组件清单)
5. [数据流架构](#数据流架构)
6. [状态管理](#状态管理)
7. [实施路线图](#实施路线图)

---

## 项目概述

### 产品定位

CryptoPulse 是一个**工业级加密货币二元期权交易信号系统**，为交易者提供：
- 实时 K 线图表与 CVD 指标
- 多周期信号分析（5m / 15m）
- AI 增强的信号验证
- 实时胜率追踪统计

### 技术栈

| 类别 | 技术 |
|------|------|
| 框架 | Next.js 14 (App Router) |
| 语言 | TypeScript |
| 样式 | Tailwind CSS + CSS Variables |
| 状态 | Zustand |
| 图表 | Lightweight Charts (TradingView) |
| 实时 | Socket.IO Client |
| 动画 | Framer Motion |
| 图标 | Lucide React |

### 设计原则

- **深色主题优先** — 减少长时间盯盘的眼部疲劳
- **信息密度适中** — 关键数据一目了然
- **实时响应** — 250ms 数据刷新
- **交易色彩语义** — 涨跌信号直观清晰

---

## 页面结构

### 主应用布局

```
┌─────────────────────────────────────────────────────────────────────┐
│                         Header (64px)                                │
│  [Logo] [Symbol▼] [5m] [15m]              [AI:✅] [WS:🟢] [🌙/☀️]   │
├─────────────────────────────────────────────────────────────────────┤
│  🟢 AI 判定：多头主导 - 做空信号已屏蔽              Regime Bar (40px) │
├─────────────────────────────────────────────────────────────────────┤
│                                                                      │
│  ┌───────────────────────────────────┐  ┌─────────────────────────┐ │
│  │  BTCUSDT | $94,250 ↑ | ⏳ 04:21   │  │ [🛡️稳健][⚖️平衡][🚀激进]│ │
│  │  ───────────────────────────────  │  │  Strategy Selector      │ │
│  │                                   │  ├─────────────────────────┤ │
│  │        Main Chart Area            │  │    Signal Panel         │ │
│  │        (K线 + 信号标记)            │  │    ─────────────────    │ │
│  │                                   │  │    当前信号状态          │ │
│  │        ~65% width                 │  │    置信度/理由          │ │
│  │                                   │  │                         │ │
│  ├───────────────────────────────────┤  │    AI 建议              │ │
│  │        CVD Chart                  │  │    SmartTrader 记忆      │ │
│  │        (累计成交量差值柱状图)       │  │                         │ │
│  │        ~200px height              │  ├─────────────────────────┤ │
│  └───────────────────────────────────┘  │    Indicators           │ │
│                                         │    ─────────────────    │ │
│  ┌───────────────────────────────────┐  │    RSI / BB / Price      │ │
│  │        Performance Stats          │  │                         │ │
│  │        (胜率统计横条)              │  ├─────────────────────────┤ │
│  │                                   │  │    Signal History       │ │
│  └───────────────────────────────────┘  │    ─────────────────    │ │
│                                         │    最近信号列表          │ │
│                                         │                         │ │
│                                         │    ~35% width           │ │
│                                         └─────────────────────────┘ │
│                                                                      │
├─────────────────────────────────────────────────────────────────────┤
│                         Footer (可选)                                │
│  [版权] [API状态] [延迟]                                             │
└─────────────────────────────────────────────────────────────────────┘
```

### 响应式断点策略

| 断点 | 布局 |
|------|------|
| < 768px (移动) | 单列垂直堆叠，底部固定信号面板 |
| 768px - 1024px (平板) | 图表 60% + 侧边栏 40% |
| > 1024px (桌面) | 图表 65% + 侧边栏 35%，完整功能 |
| > 1440px (大桌面) | 图表 70% + 侧边栏 30%，扩展指标 |

---

## 核心功能模块

### 0. 全局状态栏 (Regime Bar) ⭐ 核心功能

AI 宏观市场判定是系统的「指挥官」，决定信号屏蔽逻辑。必须在全局最显眼的位置展示。

#### 0.1 Regime 状态类型

| 状态 | 图标 | 背景色 | 文案 | 行为 |
|------|------|--------|------|------|
| BULLISH | 🟢 | `#22C55E/10` | AI 判定：多头主导 - 做空信号已屏蔽 | 隐藏 PUT 信号 |
| BEARISH | 🔴 | `#EF4444/10` | AI 判定：空头主导 - 做多信号已屏蔽 | 隐藏 CALL 信号 |
| SIDEWAYS | 🟡 | `#F59E0B/10` | AI 判定：区间震荡 - 双向交易模式 | 显示所有信号 |
| VOLATILE | ⚡ | `#EF4444/20` | 检测到剧烈波动 - 信号已暂停 | 熔断，不显示任何信号 |

#### 0.2 Regime Bar UI

```
┌─────────────────────────────────────────────────────────────────────┐
│ 🟢 AI 判定：多头主导 - 做空信号已屏蔽          [?] 了解更多         │
└─────────────────────────────────────────────────────────────────────┘
```

**样式规范：**
- 高度: 40px
- 位置: Header 正下方，全宽
- 背景: 对应状态的半透明色 + 微妙渐变
- 文字: 居中，等宽字体
- 熔断态: 边框闪烁 + 红色脉冲动画

#### 0.3 熔断态特殊处理

当 `regime === 'VOLATILE'` 时：
- 整个页面边框变为红色闪烁
- 信号面板显示"暂停中"状态
- 图表区域叠加半透明遮罩
- 播放警告音效（如果用户启用）

### 1. 实时数据展示

#### 1.1 K 线图表
- **数据源**: WebSocket `tick` / `update` 事件
- **图表库**: Lightweight Charts
- **功能**:
  - 实时 K 线更新
  - 信号标记（箭头 + 文字）
  - 布林带叠加层
  - 十字线悬停显示 OHLCV

#### 1.2 CVD 图表
- **数据源**: WebSocket `cvd` 字段
- **展示**: 柱状图
- **配色**:
  - 正值: `#22C55E` (bull)
  - 负值: `#EF4444` (bear)

#### 1.3 实时价格
- **格式**: $XX,XXX.XX
- **动效**: 数值变化闪烁
  - 上涨: 绿色背景闪烁
  - 下跌: 红色背景闪烁

#### 1.4 K 线倒计时 (Candle Countdown) ⭐ 核心功能

二元期权是跟时间赛跑的游戏，必须在显眼位置展示当前 K 线的剩余时间。

**展示位置**: 图表区域顶部工具栏

```
┌───────────────────────────────────────────────────────────────────┐
│  BTCUSDT | $94,250.00 ↑ | ⏳ 04:21                                │
│                                  ↑ 距离当前K线收盘                 │
└───────────────────────────────────────────────────────────────────┘
```

**倒计时规则**:
- 格式: `MM:SS` (如 `04:21`)
- 最后 30 秒: 变为黄色
- 最后 10 秒: 变为红色 + 数字脉冲动画
- 最后 3 秒: 全字体闪烁 + 可选音效

**紧迫感设计**:
```css
/* 正常状态 */
.countdown { color: var(--muted-foreground); }

/* 最后 30 秒 */
.countdown--warning { color: var(--warning); }

/* 最后 10 秒 */
.countdown--critical {
  color: var(--bear);
  animation: pulse-scale 0.5s infinite;
}

/* 最后 3 秒 */
.countdown--imminent {
  color: var(--bear);
  animation: flash 0.3s infinite;
  font-weight: bold;
}
```

### 2. 信号系统

#### 2.0 策略选择器 (Strategy Selector) ⭐ 核心功能

不同用户有不同的风险偏好，策略选择必须**置顶**在信号面板，一键切换。

```
┌─────────────────────────────────────┐
│ [🛡️ 稳健]  [⚖️ 平衡]  [🚀 激进]    │
│     ↑ 选中态: 渐变边框 + 底色       │
└─────────────────────────────────────┘
```

**策略参数对比**:

| 策略 | RSI 超卖 | RSI 超买 | 信号频率 | 适合人群 |
|------|----------|----------|----------|----------|
| 🛡️ 稳健 | < 25 | > 75 | 低 (4-6次/天) | 新手/保守型 |
| ⚖️ 平衡 | < 30 | > 70 | 中 (8-12次/天) | 主流用户 |
| 🚀 激进 | < 35 | > 65 | 高 (15-20次/天) | 高频交易者 |

**交互行为**:
- 切换策略: 瞬间刷新信号面板 + 图表标记
- 持久化: 保存到 localStorage
- 视觉反馈: 切换时有渐变过渡动画

**联动逻辑**:
```typescript
// 切换策略时，重新过滤信号
const filteredSignals = useMemo(() => {
  return signals.filter(s => {
    switch (activeStrategy) {
      case 'CONSERVATIVE':
        return s.confidence >= 0.7 && s.type.includes('STRONG');
      case 'BALANCED':
        return s.confidence >= 0.5;
      case 'AGGRESSIVE':
        return s.confidence >= 0.3;
    }
  });
}, [signals, activeStrategy]);
```

#### 2.1 当前信号卡片
展示最新的交易信号：

```
┌─────────────────────────────────────┐
│ [左侧色条] 强烈看涨 ↑↑              │
│                                     │
│ 置信度: ████████░░ 80%              │
│                                     │
│ 触发理由:                            │
│ • CVD 正向 (买盘占优)                │
│ • RSI 超卖 (28.5 < 30)              │
│ • 价格触及布林下轨                   │
│                                     │
│ 时间: 14:32:15 | ⏳ 剩余 04:21       │
└─────────────────────────────────────┘
```

#### 2.2 信号类型
| 类型 | 显示 | 色彩 |
|------|------|------|
| STRONG_CALL | 强烈看涨 ↑↑ | `#22C55E` 深绿 |
| CALL | 看涨 ↑ | `#86EFAC` 浅绿 |
| NEUTRAL | 中性 → | `#64748B` 灰色 |
| PUT | 看跌 ↓ | `#FCA5A5` 浅红 |
| STRONG_PUT | 强烈看跌 ↓↓ | `#EF4444` 深红 |

#### 2.3 AI 验证状态
展示 SmartTrader 的 RAG 咨询结果：

```
┌─────────────────────────────────────┐
│ 🧠 AI 分析                          │
├─────────────────────────────────────┤
│ 建议: PROCEED ✅                    │
│ 置信度: 78%                         │
│                                     │
│ "Historical win rate of 72%         │
│  suggests favorable conditions"     │
│                                     │
│ 相似案例: 5 | 历史胜率: 72%          │
└─────────────────────────────────────┘
```

#### 2.4 信号历史列表
最近 N 条信号记录：

```
┌─────────────────────────────────────┐
│ 信号历史                             │
├─────────────────────────────────────┤
│ 14:30 CALL   $94,250  AI✅ [等待]   │
│ 14:25 PUT    $94,180  AI✅ [胜]     │
│ 14:15 CALL   $94,050  AI❌ [败]     │
│ 14:10 CALL   $93,980  AI✅ [胜]     │
│ ...                                 │
└─────────────────────────────────────┘
```

### 3. 技术指标面板

#### 3.1 实时指标卡片
```
┌─────────┐ ┌─────────┐ ┌─────────┐
│ PRICE   │ │ RSI(14) │ │  CVD    │
│ $94,250 │ │  28.5   │ │ +125.8  │
│    ↑    │ │ 超卖 🟢 │ │  买盘   │
└─────────┘ └─────────┘ └─────────┘
```

#### 3.2 布林带状态
```
┌─────────────────────────────────────┐
│ 布林带 (20, 2)                      │
├─────────────────────────────────────┤
│ 上轨: $94,850  ──────────○──────   │
│ 中轨: $94,320                       │
│ 下轨: $93,790  ○                    │
│                 ↑ 当前位置          │
└─────────────────────────────────────┘
```

### 4. 胜率统计

#### 4.1 双周期胜率概览
```
┌───────────────────┬───────────────────┐
│ 5m 周期            │ 15m 周期           │
├───────────────────┼───────────────────┤
│ 24h 胜率: 68%     │ 24h 胜率: 72%     │
│ ████████░░        │ █████████░        │
│                   │                   │
│ 总信号: 45        │ 总信号: 28        │
│ 胜: 31 | 败: 14   │ 胜: 20 | 败: 8    │
│ 待结算: 3         │ 待结算: 2         │
└───────────────────┴───────────────────┘
```

#### 4.2 胜率趋势图（可选）
- 显示过去 24 小时的胜率变化曲线
- 按小时聚合

### 5. 周期切换

#### 5.1 周期选择器
```
┌───────────────────────────────────┐
│  [5m 活跃] [15m]                  │
│   ↓ 选中态有渐变底色和边框        │
└───────────────────────────────────┘
```

#### 5.2 双周期数据结构
系统同时维护 5m 和 15m 两个周期的数据：
- 切换周期只需更新显示视图
- 无需重新请求数据

### 6. 连接状态

#### 6.1 WebSocket 状态
```
🟢 已连接 / 🔴 断开连接 / 🟡 重连中
```

#### 6.2 AI 服务状态
```
AI: ✅ 在线 / ⚠️ 离线
```

#### 6.3 延迟显示（可选）
```
延迟: 12ms
```

### 7. 主题切换

#### 7.1 深色/浅色主题
- 默认深色（交易场景优化）
- 支持切换浅色主题
- 使用 CSS 变量实现主题切换
- 持久化用户偏好到 localStorage

### 8. 设置面板（可选扩展）

#### 8.1 策略参数调整
```
┌─────────────────────────────────────┐
│ 策略设置                            │
├─────────────────────────────────────┤
│ RSI 周期:     [14] ▼                │
│ RSI 超卖:     [30]                  │
│ RSI 超买:     [70]                  │
│                                     │
│ 布林带周期:   [20]                  │
│ 布林带标准差: [2]                   │
│                                     │
│ [恢复默认]         [应用]           │
└─────────────────────────────────────┘
```

#### 8.2 通知设置（可选）
```
┌─────────────────────────────────────┐
│ 通知设置                            │
├─────────────────────────────────────┤
│ ☑ 新信号时播放声音                  │
│ ☑ 强信号时浏览器通知                │
│ ☐ 只通知 AI 批准的信号              │
└─────────────────────────────────────┘
```

---

## 组件清单

### 布局组件 (Layout)

| 组件 | 路径 | 说明 |
|------|------|------|
| `RootLayout` | `app/layout.tsx` | 全局布局，字体加载，主题提供者 |
| `Header` | `components/layout/Header.tsx` | 顶部导航栏 |
| `RegimeBar` | `components/layout/RegimeBar.tsx` | ⭐ AI 宏观状态栏 (牵/熊/震荡/熔断) |
| `MainContent` | `components/layout/MainContent.tsx` | 主内容区域容器 |
| `Sidebar` | `components/layout/Sidebar.tsx` | 侧边信号面板容器 |

### 基础 UI 组件 (ui/)

| 组件 | 路径 | 说明 |
|------|------|------|
| `Button` | `components/ui/Button.tsx` | 按钮（主按钮/次级/信号） |
| `Card` | `components/ui/Card.tsx` | 卡片（标准/信号/特色） |
| `Badge` | `components/ui/Badge.tsx` | 徽章（状态/信号/脉冲） |
| `Select` | `components/ui/Select.tsx` | 下拉选择器 |
| `Tabs` | `components/ui/Tabs.tsx` | 周期切换标签页 |
| `Progress` | `components/ui/Progress.tsx` | 进度条/胜率条 |
| `Skeleton` | `components/ui/Skeleton.tsx` | 加载骨架屏 |
| `Tooltip` | `components/ui/Tooltip.tsx` | 提示工具 |

### 图表组件 (charts/)

| 组件 | 路径 | 说明 |
|------|------|------|
| `ChartContainer` | `components/charts/ChartContainer.tsx` | 图表容器 |
| `ChartToolbar` | `components/charts/ChartToolbar.tsx` | ⭐ 图表工具栏 (价格 + 倒计时) |
| `CandleCountdown` | `components/charts/CandleCountdown.tsx` | ⭐ K 线倒计时 |
| `KlineChart` | `components/charts/KlineChart.tsx` | K 线图表 |
| `CVDChart` | `components/charts/CVDChart.tsx` | CVD 柱状图 |
| `SignalMarkers` | `components/charts/SignalMarkers.tsx` | 信号标记层 |

### 交易组件 (trading/)

| 组件 | 路径 | 说明 |
|------|------|------|
| `StrategySelector` | `components/trading/StrategySelector.tsx` | ⭐ 策略选择器 (稳健/平衡/激进) |
| `SignalCard` | `components/trading/SignalCard.tsx` | 当前信号卡片 |
| `SignalHistory` | `components/trading/SignalHistory.tsx` | 信号历史列表 |
| `IndicatorPanel` | `components/trading/IndicatorPanel.tsx` | 指标面板 |
| `MetricCard` | `components/trading/MetricCard.tsx` | 单个指标卡片 |
| `PriceDisplay` | `components/trading/PriceDisplay.tsx` | 实时价格显示 |
| `BollingerStatus` | `components/trading/BollingerStatus.tsx` | 布林带状态 |

### AI 组件 (ai/)

| 组件 | 路径 | 说明 |
|------|------|------|
| `AIVerification` | `components/ai/AIVerification.tsx` | AI 验证结果 |
| `SmartTraderMemory` | `components/ai/SmartTraderMemory.tsx` | RAG 记忆展示 |
| `AIStatusBadge` | `components/ai/AIStatusBadge.tsx` | AI 状态徽章 |

### 统计组件 (stats/)

| 组件 | 路径 | 说明 |
|------|------|------|
| `PerformancePanel` | `components/stats/PerformancePanel.tsx` | 胜率统计面板 |
| `TimeframeStats` | `components/stats/TimeframeStats.tsx` | 单周期统计 |
| `WinRateBar` | `components/stats/WinRateBar.tsx` | 胜率进度条 |

### 头部组件 (header/)

| 组件 | 路径 | 说明 |
|------|------|------|
| `Logo` | `components/header/Logo.tsx` | 品牌标识 |
| `SymbolSelector` | `components/header/SymbolSelector.tsx` | 交易对选择器 |
| `TimeframeSelector` | `components/header/TimeframeSelector.tsx` | 周期选择器 |
| `ConnectionStatus` | `components/header/ConnectionStatus.tsx` | 连接状态 |
| `ThemeToggle` | `components/header/ThemeToggle.tsx` | 主题切换 |

### 通用组件 (common/)

| 组件 | 路径 | 说明 |
|------|------|------|
| `SectionLabel` | `components/common/SectionLabel.tsx` | 章节标签 |
| `LoadingSpinner` | `components/common/LoadingSpinner.tsx` | 加载动画 |
| `ErrorBoundary` | `components/common/ErrorBoundary.tsx` | 错误边界 |
| `EmptyState` | `components/common/EmptyState.tsx` | 空状态展示 |

---

## 数据流架构

### WebSocket 事件

```typescript
// 服务端 → 客户端
interface ServerToClientEvents {
  // 初始化数据 (连接时发送)
  init: (data: InitData) => void;
  
  // 实时更新 (250ms)
  update: (data: WebSocketPayload) => void;
  
  // 兼容旧版 tick
  tick: (data: TickData) => void;
  
  // 新信号推送
  signal: (signal: Signal) => void;
}

// 客户端 → 服务端
interface ClientToServerEvents {
  subscribe: (options: { symbol: string; timeframe?: string }) => void;
  unsubscribe: (symbol: string) => void;
}
```

### 数据结构

```typescript
// 多周期数据
interface MultiTimeframeData {
  '5m'?: TimeframeData;
  '15m'?: TimeframeData;
}

interface TimeframeData {
  kline: Candle | null;
  cvd: {
    value: number;
    cumulative: number;
    time: number;
  };
  indicators: {
    rsi: number | null;
    bollinger: BollingerResult | null;
  };
  signal: Signal | null;
}

// WebSocket 推送负载
interface WebSocketPayload {
  type: 'UPDATE' | 'INIT' | 'SIGNAL';
  timestamp: number;
  data: MultiTimeframeData;
  stats?: PerformanceStats;  // 胜率统计
  connection?: {
    connected: boolean;
    symbol: string;
    timeframes: string[];
  };
}
```

### REST API

| 端点 | 方法 | 说明 |
|------|------|------|
| `/api/health` | GET | 健康检查 |
| `/api/history` | GET | 获取历史 K 线和 CVD |
| `/api/signal` | GET | 获取当前信号 |
| `/api/signals/history` | GET | 获取信号历史 |
| `/api/stats/performance` | GET | 获取胜率统计 |
| `/api/stats/signals` | GET | 获取追踪的信号 |
| `/api/llm/status` | GET | LLM 服务状态 |
| `/api/smarttrader/status` | GET | SmartTrader 状态 |
| `/api/smarttrader/memories` | GET | 获取交易记忆 |

---

## 状态管理

### Zustand Store 设计

```typescript
// stores/marketStore.ts
interface MarketState {
  // 连接状态
  isConnected: boolean;
  symbol: string;
  activeTimeframe: Timeframe;
  
  // ⭐ 新增: 市场状态 (Regime)
  marketRegime: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';
  
  // ⭐ 新增: 策略选择
  activeStrategy: 'CONSERVATIVE' | 'BALANCED' | 'AGGRESSIVE';
  
  // ⭐ 新增: K 线倒计时 (秒)
  candleCountdown: number;
  
  // 多周期数据
  data: {
    '5m': TimeframeState;
    '15m': TimeframeState;
  };
  
  // 当前信号
  currentSignal: Signal | null;
  signalHistory: Signal[];
  
  // 胜率统计
  stats: PerformanceStats;
  
  // AI 状态
  aiStatus: {
    llmEnabled: boolean;
    smartTraderEnabled: boolean;
  };
  
  // Actions
  setConnected: (connected: boolean) => void;
  setTimeframe: (tf: Timeframe) => void;
  setRegime: (regime: MarketState['marketRegime']) => void;  // 新增
  setStrategy: (strategy: MarketState['activeStrategy']) => void;  // 新增
  updateCountdown: (seconds: number) => void;  // 新增
  updateData: (payload: WebSocketPayload) => void;
  addSignal: (signal: Signal) => void;
  setStats: (stats: PerformanceStats) => void;
}

interface TimeframeState {
  klines: Candle[];
  cvd: CVDBar[];
  currentKline: Candle | null;
  currentCvd: { value: number; cumulative: number };
  indicators: {
    rsi: number | null;
    bollinger: BollingerResult | null;
  };
  // ⭐ 新增: 当前 K 线开盘时间 (ms)
  candleOpenTime: number | null;
}
```

### 主题状态

```typescript
// stores/themeStore.ts
interface ThemeState {
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  setTheme: (theme: 'light' | 'dark') => void;
}
```

### 设置状态（可选）

```typescript
// stores/settingsStore.ts
interface SettingsState {
  soundEnabled: boolean;
  notificationEnabled: boolean;
  onlyAIApproved: boolean;
  setSoundEnabled: (enabled: boolean) => void;
  // ...
}
```

---

## 实施路线图

### Phase 1: 基础架构 (优先级: P0)

**目标**: 搭建项目基础，实现核心数据流

1. **设计系统集成**
   - [ ] 配置 Tailwind CSS 变量
   - [ ] 加载 Google Fonts (Calistoga + Inter + JetBrains Mono)
   - [ ] 实现 `cn()` 工具函数
   - [ ] 创建全局 CSS 变量 (浅色/深色主题)

2. **基础组件库**
   - [ ] Button 组件 (主按钮/次级/信号)
   - [ ] Card 组件 (标准/信号/特色)
   - [ ] Badge 组件 (状态/脉冲)
   - [ ] Skeleton 骨架屏

3. **布局框架**
   - [ ] RootLayout (字体 + 主题提供者)
   - [ ] Header 组件
   - [ ] ⭐ **RegimeBar 组件** (AI 宏观状态栏)
   - [ ] 主内容 + 侧边栏布局
   - [ ] 响应式断点处理

4. **状态管理**
   - [ ] marketStore 初始化 (包含 regime + strategy + countdown)
   - [ ] themeStore 初始化
   - [ ] WebSocket hook (useSocket)

### Phase 2: 图表系统 (优先级: P0)

**目标**: 实现专业级交易图表

1. **图表工具栏**
   - [ ] ChartToolbar 容器 (价格 + 倒计时)
   - [ ] PriceDisplay 实时价格 (带闪烁动效)
   - [ ] ⭐ **CandleCountdown 倒计时** (最后10秒红色脉冲)

2. **K 线图表**
   - [ ] ChartContainer 容器
   - [ ] Lightweight Charts 集成
   - [ ] 实时 K 线更新
   - [ ] 信号标记 (箭头 + 文字)
   - [ ] 十字线交互

3. **CVD 图表**
   - [ ] CVD 柱状图实现
   - [ ] 正负值配色
   - [ ] 与 K 线图表同步滚动

4. **图表优化**
   - [ ] 响应式尺寸调整
   - [ ] 图表时间轴同步
   - [ ] 性能优化 (防抖/节流)

### Phase 3: 信号系统 (优先级: P0)

**目标**: 实现完整的信号展示

1. **⭐ 策略选择器**
   - [ ] **StrategySelector 组件** (稳健/平衡/激进)
   - [ ] 选中态渐变边框样式
   - [ ] 策略切换联动信号过滤
   - [ ] 偷好持久化 (localStorage)

2. **当前信号**
   - [ ] SignalCard 组件
   - [ ] 信号类型样式 (颜色/图标)
   - [ ] 置信度进度条
   - [ ] 触发理由列表
   - [ ] 信号内倒计时显示

3. **AI 验证**
   - [ ] AIVerification 组件
   - [ ] SmartTrader 建议展示
   - [ ] 相似案例/历史胜率

4. **信号历史**
   - [ ] SignalHistory 列表
   - [ ] 信号状态 (等待/胜/败)
   - [ ] 时间格式化

### Phase 4: 指标面板 (优先级: P1)

**目标**: 实现指标数据展示

1. **指标卡片**
   - [ ] MetricCard 组件
   - [ ] PriceDisplay (带闪烁动效)
   - [ ] RSI 状态 (超买/超卖/中性)
   - [ ] CVD 累计值

2. **布林带状态**
   - [ ] BollingerStatus 组件
   - [ ] 当前价格位置可视化

3. **IndicatorPanel 整合**
   - [ ] 响应式网格布局
   - [ ] 数据实时更新

### Phase 5: 胜率统计 (优先级: P1)

**目标**: 实现胜率追踪展示

1. **统计面板**
   - [ ] PerformancePanel 组件
   - [ ] TimeframeStats 卡片
   - [ ] WinRateBar 进度条

2. **双周期对比**
   - [ ] 5m vs 15m 并排展示
   - [ ] 胜/败/待结算计数

### Phase 6: 头部功能 (优先级: P1)

**目标**: 完善头部导航功能

1. **Logo 和品牌**
   - [ ] Logo 组件
   - [ ] 副标题

2. **选择器**
   - [ ] SymbolSelector (交易对)
   - [ ] TimeframeSelector (周期切换)

3. **状态指示**
   - [ ] ConnectionStatus
   - [ ] AIStatusBadge
   - [ ] ThemeToggle

### Phase 7: 响应式和动效 (优先级: P2)

**目标**: 优化用户体验

1. **响应式适配**
   - [ ] 移动端布局
   - [ ] 平板端布局
   - [ ] 大桌面端布局

2. **入场动画**
   - [ ] Framer Motion 集成
   - [ ] fadeInUp 效果
   - [ ] stagger 交错动画

3. **交互动效**
   - [ ] 卡片悬停效果
   - [ ] 按钮点击反馈
   - [ ] 数值变化闪烁

### Phase 8: 高级功能 (优先级: P3)

**目标**: 可选扩展功能

1. **设置面板**
   - [ ] 策略参数调整
   - [ ] 通知设置
   - [ ] 偏好持久化

2. **通知系统**
   - [ ] 声音提示
   - [ ] 浏览器通知
   - [ ] 信号过滤

3. **其他优化**
   - [ ] PWA 支持
   - [ ] 离线缓存
   - [ ] 性能监控

---

## 文件结构

```
apps/web/src/
├── app/
│   ├── layout.tsx              # 根布局
│   ├── page.tsx                # 主页面
│   ├── globals.css             # 全局样式 + CSS 变量
│   └── providers.tsx           # 全局 Provider
│
├── components/
│   ├── ui/                     # 基础 UI 组件
│   │   ├── Button.tsx
│   │   ├── Card.tsx
│   │   ├── Badge.tsx
│   │   ├── Select.tsx
│   │   ├── Tabs.tsx
│   │   ├── Progress.tsx
│   │   ├── Skeleton.tsx
│   │   ├── Tooltip.tsx
│   │   └── index.ts
│   │
│   ├── layout/                 # 布局组件
│   │   ├── Header.tsx
│   │   ├── RegimeBar.tsx         # ⭐ AI 宏观状态栏
│   │   ├── MainContent.tsx
│   │   ├── Sidebar.tsx
│   │   └── index.ts
│   │
│   ├── charts/                 # 图表组件
│   │   ├── ChartContainer.tsx
│   │   ├── ChartToolbar.tsx      # ⭐ 图表工具栏 (价格+倒计时)
│   │   ├── CandleCountdown.tsx   # ⭐ K线倒计时
│   │   ├── KlineChart.tsx
│   │   ├── CVDChart.tsx
│   │   ├── SignalMarkers.tsx
│   │   └── index.ts
│   │
│   ├── trading/                # 交易组件
│   │   ├── StrategySelector.tsx  # ⭐ 策略选择器
│   │   ├── SignalCard.tsx
│   │   ├── SignalHistory.tsx
│   │   ├── IndicatorPanel.tsx
│   │   ├── MetricCard.tsx
│   │   ├── PriceDisplay.tsx
│   │   ├── BollingerStatus.tsx
│   │   └── index.ts
│   │
│   ├── ai/                     # AI 组件
│   │   ├── AIVerification.tsx
│   │   ├── SmartTraderMemory.tsx
│   │   ├── AIStatusBadge.tsx
│   │   └── index.ts
│   │
│   ├── stats/                  # 统计组件
│   │   ├── PerformancePanel.tsx
│   │   ├── TimeframeStats.tsx
│   │   ├── WinRateBar.tsx
│   │   └── index.ts
│   │
│   ├── header/                 # 头部组件
│   │   ├── Logo.tsx
│   │   ├── SymbolSelector.tsx
│   │   ├── TimeframeSelector.tsx
│   │   ├── ConnectionStatus.tsx
│   │   ├── ThemeToggle.tsx
│   │   └── index.ts
│   │
│   └── common/                 # 通用组件
│       ├── SectionLabel.tsx
│       ├── LoadingSpinner.tsx
│       ├── ErrorBoundary.tsx
│       ├── EmptyState.tsx
│       └── index.ts
│
├── hooks/
│   ├── useSocket.ts            # WebSocket 连接
│   ├── useMarketData.ts        # 市场数据 hook
│   ├── useCandleCountdown.ts   # ⭐ K线倒计时 hook
│   ├── useTheme.ts             # 主题 hook
│   └── useLocalStorage.ts      # 本地存储 hook
│
├── stores/
│   ├── marketStore.ts          # 市场数据状态 (含 regime/strategy/countdown)
│   ├── themeStore.ts           # 主题状态
│   └── settingsStore.ts        # 设置状态
│
├── lib/
│   ├── utils.ts                # 工具函数 (cn, formatPrice, formatCountdown)
│   ├── socket.ts               # Socket.IO 客户端
│   ├── api.ts                  # REST API 封装
│   ├── signalFilter.ts         # ⭐ 信号过滤逻辑 (strategy + regime)
│   └── constants.ts            # 常量定义
│
├── types/
│   └── index.ts                # TypeScript 类型定义
│
└── styles/
    └── animations.css          # 动画定义 (含 countdown 脉冲)
```

---

## 版本记录

| 版本 | 日期 | 变更 |
|:-----|:-----|:-----|
| 1.0.0 | 2026-01-10 | 初始版本，完整前端策划 |
| 1.1.0 | 2026-01-10 | 新增 3 个核心功能: RegimeBar + StrategySelector + CandleCountdown |

---

## 参考资源

- [设计系统规范](./DESIGN_SYSTEM.md)
- [项目技术规格](./PROJECT_SPEC.md)
- [Lightweight Charts 文档](https://tradingview.github.io/lightweight-charts/)
- [Zustand 文档](https://docs.pmnd.rs/zustand)
- [Framer Motion 文档](https://www.framer.com/motion/)
