# CryptoPulse V3 - 工业级二元期权预测 SaaS

> 基于开源生态快速构建，专注业务逻辑而非基础设施

---

## ⭐ 快速参考

### Docker 命令
```bash
# 启动服务
cd /Users/hezonglin/SynologyDrive/new\ guess/cryptopulse
docker-compose up -d

# 重启 server (代码修改后)
docker restart cryptopulse-server

# 重新构建 (Dockerfile 修改后)
docker-compose up -d --build server

# 查看日志
docker logs cryptopulse-server --tail 50

# 进入容器
docker exec -it cryptopulse-server sh
```

### 端口配置
- **Server**: http://localhost:3005
- **Web**: http://localhost:3006  
- **Redis**: localhost:6379

### API 端点
```bash
# 健康检查
curl http://localhost:3005/api/health

# 交易历史
curl "http://localhost:3005/api/trades/history?limit=50"

# 交易统计
curl http://localhost:3005/api/trades/stats

# 重新加载 LanceDB
curl -X POST http://localhost:3005/api/trades/reload

# 查找相似交易
curl "http://localhost:3005/api/trades/similar?direction=CALL&regime=SIDEWAYS&rsi=35"
```

### 回测脚本
```bash
cd apps/server

# 原始策略回测 (无AI)
npx tsx src/scripts/backtest-elite-v2.ts

# AI决策回测 (需要 DEEPSEEK_API_KEY)
npx tsx src/scripts/backtest-elite-ai.ts
```

---

## 零、核心架构特性

### 实时触发机制
```
┌───────────────────────────────────────────────────────────┐
│  指标计算层 (慢)                                              │
│  - 基于 10m/30m K线计算 RSI, BB, EMA                         │
│  - 每 10m/30m 更新一次                                       │
│  - 提供"大方向"参考                                           │
└───────────────────────────────────────────────────────────┘
                              │
                              ▼
┌───────────────────────────────────────────────────────────┐
│  实时触发层 (快) - 每秒检测                                    │
│  - 用 1m K线的实时价格                                        │
│  - 检测价格是否触及关键位置:                                    │
│    • 突破 BB 上/下轨                                         │
│    • RSI 进入超买/超卖区                                      │
│    • 价格与 EMA 交叉                                         │
│  - 一旦触发 → 立即发信号                                      │
└───────────────────────────────────────────────────────────┘
```

### 10m K线聚合
- **Binance API 不支持 10m 周期**，返回 `Invalid interval`
- **解决方案**: 从 1m K线实时聚合生成 10m K线
- **聚合逻辑**: 对齐到 10 分钟边界 (xx:00, xx:10, xx:20...)
  - Open: 第一根 1m 的 open
  - High: 10 根 1m 的最高价
  - Low: 10 根 1m 的最低价
  - Close: 最后一根 1m 的 close
  - Volume: 10 根 1m 的成交量累加

### 持仓周期
| 周期 | K线数据源 | 说明 |
|------|----------|------|
| 10m | 1m 聚合 | 适合短线交易 |
| 30m | Binance 原生 | 适合中线交易 |

### 去重机制
- 同一根 K线 + 同一方向 = 不重复触发
- 5 分钟信号冷却时间

---

## 一、设计哲学

| 原则 | 说明 |
|------|------|
| Don't Reinvent the Wheel | 严禁手写基础算法和连接逻辑 |
| Integration First | 优先使用成熟 NPM 包 |
| Focus on Alpha | 代码只关注 CVD + 价格的逻辑组合 |

---

## 二、技术栈

### 后端 (apps/server)

| 类别 | 包名 | 用途 |
|------|------|------|
| API 交互 | `ccxt` | 拉取历史 K 线，标准化输出 |
| WebSocket | `binance-connector-node` | 官方库，实时流，自动重连 |
| 技术指标 | `technicalindicators` | RSI, SMA, EMA, Bollinger Bands, MACD, ATR |
| 数据结构 | `denque` | 高性能双端队列 (比 Array 快 4x) |
| 缓存 | `redis` | 数据持久化 |
| HTTP | `fastify` | 高性能 Web 框架 |
| WebSocket | `socket.io` | 前端实时推送 |
| 向量数据库 | `@lancedb/lancedb` | AI决策历史存储 + 相似交易搜索 |
| AI | `DeepSeek API` | 交易决策 + 复盘分析 |
| 工具 | `dayjs`, `lodash`, `zod` | 时间/数据/校验 |
| 日志 | `winston` | 结构化日志 |

### 前端 (apps/web)

| 类别 | 包名 | 用途 |
|------|------|------|
| 框架 | `next` | React SSR |
| 图表 | `lightweight-charts` | TradingView 开源图表 |
| WebSocket | `socket.io-client` | 实时数据接收 |
| 状态 | `zustand` | 轻量状态管理 |
| 样式 | `tailwindcss` | 原子化 CSS |
| 图标 | `lucide-react` | 图标库 |

---

## 三、系统架构

```
┌─────────────────────────────────────────────────────────────────────┐
│                         Binance API                                  │
│   ccxt.fetchOHLCV() (历史)    binance-connector WS (实时)            │
└───────────────────────────┬─────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────────┐
│                      apps/server (Fastify)                           │
│                                                                      │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌───────────┐   │
│  │ MarketSvc   │  │ CVDService  │  │ IndicatorSvc│  │ StrategySvc│  │
│  │ - ccxt      │  │ - 手写累加  │  │ - RSI       │  │ - 背离    │   │
│  │ - binance-  │  │ - denque    │  │ - Bollinger │  │ - 多指标  │   │
│  │   connector │  │             │  │ - EMA/SMA   │  │   组合    │   │
│  └─────────────┘  └─────────────┘  └─────────────┘  └───────────┘   │
│         │                │                │               │          │
│         └────────────────┴────────────────┴───────────────┘          │
│                                   │                                  │
│                    ┌──────────────┼──────────────┐                   │
│                    ▼              ▼              ▼                   │
│              ┌─────────┐  ┌────────────┐  ┌───────────┐              │
│              │  Redis  │  │ Socket.IO  │  │ REST API  │              │
│              └─────────┘  └────────────┘  └───────────┘              │
└─────────────────────────────┬───────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────────┐
│                        apps/web (Next.js)                            │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │  [BTCUSDT ▼] [1m] [5m] [15m]              🟢 Connected       │    │
│  ├─────────────────────────────────────────────────────────────┤    │
│  │                    K线 + 信号标记                             │    │
│  ├─────────────────────────────────────────────────────────────┤    │
│  │                    CVD 柱状图                                 │    │
│  ├─────────────────────────────────────────────────────────────┤    │
│  │  RSI: 32 | BB: Lower | Signal: STRONG CALL 🟢               │    │
│  └─────────────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 四、核心模块设计

### 4.1 MarketService (数据获取 + 10m K线聚合)

```typescript
import ccxt from 'ccxt';
import { WebsocketClient } from 'binance';

class MarketService {
  // 支持的时间帧: 1m, 5m, 10m, 15m, 30m
  // Binance 原生支持: 1m, 5m, 15m, 30m
  // 10m 由我们从 1m 聚合生成
  
  // 获取历史 K 线
  async loadAllHistoricalData(symbol: string) {
    // 1. 加载 Binance 原生周期 (1m, 5m, 15m, 30m)
    for (const tf of ['1m', '5m', '15m', '30m']) {
      const ohlcv = await exchange.fetchOHLCV(symbol, tf, undefined, 1000);
      // ...存入 buffer
    }
    
    // 2. 从 1m 聚合生成 10m K线
    this.aggregate10mFromM1();
  }
  
  // 10m K线聚合算法
  private aggregate10mFromM1() {
    const m1Buffer = this.priceBuffers.get('1m')!;
    const m1Candles = m1Buffer.toArray();
    
    // 按 10 分钟周期分组
    const grouped = new Map<number, Candle[]>();
    for (const candle of m1Candles) {
      const tenMinPeriod = Math.floor(candle.time / 600) * 600;
      if (!grouped.has(tenMinPeriod)) {
        grouped.set(tenMinPeriod, []);
      }
      grouped.get(tenMinPeriod)!.push(candle);
    }
    
    // 聚合每组的 OHLCV
    for (const [time, candles] of grouped.entries()) {
      const aggregated: Candle = {
        time,
        open: candles[0].open,
        high: Math.max(...candles.map(c => c.high)),
        low: Math.min(...candles.map(c => c.low)),
        close: candles[candles.length - 1].close,
        volume: candles.reduce((sum, c) => sum + c.volume, 0),
      };
      this.priceBuffers.get('10m')!.push(aggregated);
    }
  }
  
  // 实时更新 10m K线 (每次 1m K线更新时调用)
  private update10mFromM1(m1Candle: Candle, isClosed: boolean) {
    const tenMinPeriod = Math.floor(m1Candle.time / 600) * 600;
    const current10m = this.currentKlines.get('10m');
    
    if (!current10m || current10m.time !== tenMinPeriod) {
      // 新的 10m 周期开始
      if (current10m) {
        this.priceBuffers.get('10m')!.push(current10m);
      }
      this.currentKlines.set('10m', {
        time: tenMinPeriod,
        open: m1Candle.open,
        high: m1Candle.high,
        low: m1Candle.low,
        close: m1Candle.close,
        volume: m1Candle.volume,
      });
    } else {
      // 更新现有 10m K线
      this.currentKlines.set('10m', {
        time: tenMinPeriod,
        open: current10m.open,
        high: Math.max(current10m.high, m1Candle.high),
        low: Math.min(current10m.low, m1Candle.low),
        close: m1Candle.close,
        volume: current10m.volume + (isClosed ? m1Candle.volume : 0),
      });
    }
  }
}
```

### 4.2 CVDService (CVD 计算 - 唯一需要手写的核心逻辑)

```typescript
import Denque from 'denque';

interface CVDBar {
  time: number;
  value: number;      // 单根 K 线的 CVD
  cumulative: number; // 累计 CVD
}

class CVDService {
  private cache = new Denque<CVDBar>();
  private currentMinute = 0;
  private currentCVD = 0;
  private cumulativeCVD = 0;
  
  private readonly MAX_LENGTH = 1000;
  
  processTrade(trade: AggTrade) {
    const qty = parseFloat(trade.q);
    const minute = Math.floor(trade.T / 60000) * 60;
    
    // 周期切换
    if (minute !== this.currentMinute && this.currentMinute !== 0) {
      this.closePeriod();
    }
    
    this.currentMinute = minute;
    
    // CVD 计算: m=true 表示 Taker Buy
    const delta = trade.m ? qty : -qty;
    this.currentCVD += delta;
    this.cumulativeCVD += delta;
  }
  
  private closePeriod() {
    const bar: CVDBar = {
      time: this.currentMinute,
      value: this.currentCVD,
      cumulative: this.cumulativeCVD,
    };
    
    this.cache.push(bar);
    if (this.cache.length > this.MAX_LENGTH) {
      this.cache.shift();
    }
    
    this.currentCVD = 0;
  }
  
  getHistory(): CVDBar[] {
    return this.cache.toArray();
  }
  
  getCurrent(): { value: number; cumulative: number } {
    return { value: this.currentCVD, cumulative: this.cumulativeCVD };
  }
}
```

### 4.3 IndicatorService (技术指标 - 使用库)

```typescript
import { RSI, BollingerBands, SMA, EMA } from 'technicalindicators';

class IndicatorService {
  // RSI 计算
  static calculateRSI(closes: number[], period = 14): number[] {
    return RSI.calculate({ values: closes, period });
  }
  
  // 布林带计算
  static calculateBollinger(closes: number[], period = 20, stdDev = 2) {
    return BollingerBands.calculate({
      values: closes,
      period,
      stdDev,
    });
  }
  
  // SMA
  static calculateSMA(values: number[], period: number): number[] {
    return SMA.calculate({ values, period });
  }
  
  // EMA
  static calculateEMA(values: number[], period: number): number[] {
    return EMA.calculate({ values, period });
  }
  
  // 获取最新指标值
  static getLatestIndicators(closes: number[]) {
    const rsi = this.calculateRSI(closes);
    const bb = this.calculateBollinger(closes);
    
    return {
      rsi: rsi[rsi.length - 1],
      bollinger: bb[bb.length - 1],
    };
  }
}
```

### 4.4 ConfigurableStrategyService (实时触发信号生成)

```typescript
/**
 * 实时触发机制:
 * - 指标基于持仓周期的K线计算 (10m/30m)
 * - 但用实时价格(每秒)检测是否满足策略条件
 */
class ConfigurableStrategyService {
  static analyzeRealtime(params: {
    symbol: string;
    realtimePrice: number;   // 1m K线的实时价格
    holdingPeriod: '10m' | '30m';
    regime: MarketRegime;
  }): Signal | null {
    const { realtimePrice, holdingPeriod, regime } = params;
    
    // 直接使用持仓周期对应的 K线计算指标
    // 10m K线由我们从 1m 聚合生成
    const buffer = marketService.getPriceBuffer(holdingPeriod);
    const closes = buffer.map(c => c.close);
    
    // 指标计算 - 基于 10m/30m K线
    const rsi = RSI.calculate({ values: closes, period: 14 });
    const bb = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
    
    // 构建市场上下文 - 使用实时价格
    const ctx = {
      price: realtimePrice,  // 1m 实时价格
      rsi: rsi[rsi.length - 1],
      bbUpper: bb[bb.length - 1]?.upper,
      bbLower: bb[bb.length - 1]?.lower,
      // ... 其他指标
    };
    
    // 匹配策略 - 用实时价格检测条件
    for (const strategy of enabledStrategies) {
      if (this.checkConditions(strategy, ctx)) {
        return {
          type: strategy.direction === 'long' ? 'CALL' : 'PUT',
          price: realtimePrice,
          time: Date.now(),
          reasons: [strategy.name, strategy.description],
          confidence: strategy.historicalWinRate / 100,
        };
      }
    }
    
    return null;
  }
  
  // 检查策略条件 - 使用实时价格
  private static checkConditions(strategy: StrategyConfig, ctx: MarketContext): boolean {
    const { conditions } = strategy;
    
    // 布林带位置检测 - 用实时价格 vs 轨道
    if (conditions.bbPosition === 'above_upper') {
      if (ctx.price <= ctx.bbUpper) return false;
    } else if (conditions.bbPosition === 'below_lower') {
      if (ctx.price >= ctx.bbLower) return false;
    }
    
    // RSI 检测
    if (conditions.rsiMin && ctx.rsi < conditions.rsiMin) return false;
    if (conditions.rsiMax && ctx.rsi > conditions.rsiMax) return false;
    
    return true;
  }
}
```

### 最佳实践总结
| 维度 | 建议 |
|------|------|
| **指标周期** | 保持 10m/30m（稳定、不噪音） |
| **触发频率** | 每秒（用实时价格检测） |
| **触发条件** | 价格 vs 预设阈值（BB轨道、RSI区间） |
| **去重机制** | 同一 10m 周期内相同方向只触发一次 |

---

## 五、PriceCache (高性能缓存)

```typescript
import Denque from 'denque';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

class PriceCache {
  private cache = new Denque<Candle>();
  private readonly maxLength: number;
  
  constructor(maxLength = 1000) {
    this.maxLength = maxLength;
  }
  
  push(candle: Candle) {
    this.cache.push(candle);
    if (this.cache.length > this.maxLength) {
      this.cache.shift();
    }
  }
  
  update(candle: Candle) {
    const last = this.cache.peekBack();
    if (last && last.time === candle.time) {
      // 更新当前 K 线
      this.cache.pop();
    }
    this.push(candle);
  }
  
  getAll(): Candle[] {
    return this.cache.toArray();
  }
  
  getCloses(): number[] {
    return this.cache.toArray().map(c => c.close);
  }
  
  getHighs(): number[] {
    return this.cache.toArray().map(c => c.high);
  }
  
  getLows(): number[] {
    return this.cache.toArray().map(c => c.low);
  }
  
  getLast(n: number): Candle[] {
    const arr = this.cache.toArray();
    return arr.slice(-n);
  }
}
```

---

## 六、API 设计

### REST API

```typescript
// 获取历史数据
GET /api/history?symbol=BTCUSDT&timeframe=1m&limit=500
Response: {
  klines: Candle[],
  cvd: CVDBar[],
  indicators: {
    rsi: number[],
    bollinger: BollingerResult[],
  }
}

// 获取当前信号
GET /api/signal?symbol=BTCUSDT
Response: Signal

// 健康检查
GET /api/health
Response: { status: 'ok', redis: boolean, ws: boolean }
```

### Socket.IO Events

```typescript
// Server → Client
interface ServerToClientEvents {
  init: (data: InitData) => void;
  tick: (data: TickData) => void;
  signal: (signal: Signal) => void;
}

interface TickData {
  symbol: string;
  kline: Candle;
  cvd: { value: number; cumulative: number };
  indicators: { rsi: number; bollinger: BollingerResult };
}

// Client → Server  
interface ClientToServerEvents {
  subscribe: (symbol: string) => void;
  unsubscribe: (symbol: string) => void;
}
```

---

## 七、项目结构

```
cryptopulse/
├── package.json           # Turborepo workspaces
├── turbo.json
├── .env.example
├── .gitignore
├── README.md
│
├── apps/
│   ├── server/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── index.ts
│   │       ├── app.ts
│   │       ├── config/
│   │       │   └── index.ts
│   │       ├── services/
│   │       │   ├── MarketService.ts
│   │       │   ├── CVDService.ts
│   │       │   ├── IndicatorService.ts
│   │       │   ├── StrategyService.ts
│   │       │   ├── PriceCache.ts
│   │       │   └── RedisService.ts
│   │       ├── routes/
│   │       │   ├── history.ts
│   │       │   ├── signal.ts
│   │       │   └── health.ts
│   │       ├── socket/
│   │       │   └── index.ts
│   │       ├── utils/
│   │       │   └── logger.ts
│   │       └── types/
│   │           └── index.ts
│   │
│   └── web/
│       ├── package.json
│       ├── next.config.js
│       ├── tailwind.config.js
│       ├── tsconfig.json
│       └── src/
│           ├── app/
│           │   ├── layout.tsx
│           │   └── page.tsx
│           ├── components/
│           │   ├── Chart/
│           │   │   ├── ChartContainer.tsx
│           │   │   ├── KlineChart.tsx
│           │   │   └── CVDChart.tsx
│           │   ├── Signal/
│           │   │   ├── SignalPanel.tsx
│           │   │   └── SignalBadge.tsx
│           │   ├── Header/
│           │   │   ├── Header.tsx
│           │   │   ├── SymbolSelector.tsx
│           │   │   └── ConnectionStatus.tsx
│           │   └── Indicators/
│           │       └── IndicatorPanel.tsx
│           ├── hooks/
│           │   ├── useSocket.ts
│           │   └── useMarketData.ts
│           ├── stores/
│           │   └── marketStore.ts
│           ├── lib/
│           │   ├── socket.ts
│           │   └── api.ts
│           └── types/
│               └── index.ts
│
└── packages/
    └── shared/
        ├── package.json
        └── src/
            └── types.ts
```

---

## 八、环境变量

```env
# .env.example

# Redis
REDIS_URL=redis://localhost:6379

# Server
PORT=3001
NODE_ENV=development

# 默认配置
DEFAULT_SYMBOL=BTCUSDT
DEFAULT_TIMEFRAME=1m

# 策略参数
RSI_PERIOD=14
RSI_OVERSOLD=30
RSI_OVERBOUGHT=70
BB_PERIOD=20
BB_STD_DEV=2

# 日志
LOG_LEVEL=info

# 前端
NEXT_PUBLIC_API_URL=http://localhost:3001
NEXT_PUBLIC_WS_URL=http://localhost:3001
```

---

## 九、AI 决策系统 (TradeDecisionService)

### 核心功能
1. **信号决策**: DeepSeek AI 判断是否执行交易
2. **相似交易搜索**: LanceDB 向量数据库查找历史相似案例
3. **交易复盘**: AI 分析成功/失败原因
4. **经验积累**: 存入 LanceDB 供下次参考

### 特征向量 (8维)
```
[0] RSI 归一化 (0-1)
[1] CVD 符号 (-1, 0, 1)
[2] 布林带位置 (-1 下轨, 0 中轨, 1 上轨)
[3] 交易方向 (1 CALL, -1 PUT)
[4-7] 市场状态 one-hot (BULLISH, BEARISH, SIDEWAYS, VOLATILE)
```

### 数据存储
- **路径**: `apps/server/data/trades/trade_decisions.lance`
- **Docker 挂载**: `./apps/server/data:/app/data`

### 环境变量
```env
# apps/server/.env
DEEPSEEK_API_KEY=sk-xxx  # DeepSeek API 密钥
```

---

## 十、精英策略胜率数据

### 高胜率策略 (>65%) - 推荐使用
| 策略 | 胜率 | 说明 |
|------|------|------|
| 长周期涨 | 82% | mom20 > 1.5% 做空 |
| 晚间下跌 | 71% | late盘 + mom10 < -0.4% 做多 |
| 美盘超涨 | 71% | us盘 + mom10 > 0.7% 做空 |
| Doji多 | 69% | doji + mom5 < -0.3% 做多 |
| BB收窄多 | 67% | BB宽度<2% + 突破下轨 做多 |
| 缩量跌 | 65% | 低成交量 + mom5 < -0.3% 做多 |

### 低胜率策略 (<55%) - 应拒绝
| 策略 | 胜率 |
|------|------|
| Doji空 | 33% |
| 短期急涨 | 33% |
| 长周期跌 | 32% |
| 放量大阴 | 20% |
| MACD正区 | 49% |

---

## 十一、Docker 配置

### docker-compose.yml 关键配置
```yaml
server:
  volumes:
    - ./apps/server/src:/app/src     # 代码热更新
    - ./apps/server/data:/app/data   # LanceDB 数据持久化
  ports:
    - "3005:3005"
```

### Dockerfile
```dockerfile
# 使用 tsx watch 支持热更新
CMD ["npx", "tsx", "watch", "src/index.ts"]
```

### 注意事项
- 代码修改后 Docker 会自动热更新 (tsx watch)
- 回测脚本在宿主机运行，数据通过 volume 共享给容器
- 回测完成后调用 `/api/trades/reload` 刷新数据

---

## 十二、开发任务清单

### ❗ 重要开发规范
> **禁止使用模拟数据！** 本项目必须始终使用 Binance 真实市场数据。

### Phase 1-5: 基础功能 ✅
- [x] 数据获取 (ccxt + binance-connector)
- [x] CVD 计算 + 技术指标
- [x] 策略引擎 + 信号生成
- [x] REST API + Socket.IO
- [x] Next.js 前端

### Phase 6: AI 决策系统 ✅
- [x] DeepSeek API 集成
- [x] LanceDB 向量数据库
- [x] 交易决策 + 复盘
- [x] 相似交易搜索

### Phase 7: 回测系统 ✅
- [x] backtest-elite-v2.ts (30策略回测)
- [x] backtest-elite-ai.ts (AI决策回测)
- [x] 回测数据存入 LanceDB

---

## 十、关键开源库使用说明

### ccxt - 获取历史 K 线

```typescript
import ccxt from 'ccxt';

const exchange = new ccxt.binance({ enableRateLimit: true });

// 获取 BTC/USDT 1m K 线
const ohlcv = await exchange.fetchOHLCV('BTC/USDT', '1m', undefined, 1000);
// 返回: [[timestamp, open, high, low, close, volume], ...]
```

### binance-connector - 实时 WebSocket

```typescript
import { WebsocketStream } from '@binance/connector';

const ws = new WebsocketStream({
  callbacks: {
    message: (data) => console.log(data),
  },
  wsURL: 'wss://fstream.binance.com', // 合约
});

ws.aggTrade('btcusdt'); // 订阅逐笔成交
```

### technicalindicators - 技术指标

```typescript
import { RSI, BollingerBands } from 'technicalindicators';

const closes = [44, 44.5, 45, 45.5, 46, ...];

// RSI
const rsi = RSI.calculate({ values: closes, period: 14 });

// 布林带
const bb = BollingerBands.calculate({
  values: closes,
  period: 20,
  stdDev: 2,
});
// 返回: [{ lower, middle, upper, pb }, ...]
```

### denque - 高性能队列

```typescript
import Denque from 'denque';

const queue = new Denque<number>();
queue.push(1);
queue.push(2);
queue.shift(); // 移除头部
queue.peekBack(); // 查看尾部
queue.toArray(); // 转数组
```

---

## 十三、常见问题

### Q: 前端看不到回测数据?
A: 回测脚本在宿主机运行，Docker 容器需要重新加载数据:
```bash
curl -X POST http://localhost:3005/api/trades/reload
```

### Q: Docker 代码修改不生效?
A: 确保 Dockerfile 使用 `tsx watch`，或重启容器:
```bash
docker restart cryptopulse-server
```

### Q: API 返回空数据?
A: 检查 LanceDB 是否初始化:
```bash
docker logs cryptopulse-server --tail 20 | grep LanceDB
```

### Q: AI 通过率太高/太低?
A: 修改 `TradeDecisionService.ts` 中的 `buildDecisionPrompt` 函数。

---

*文档版本: v3.2*
*更新时间: 2026-01-11*

---

## 十四、更新日志

### v3.2 (2026-01-11)
- 新增 10m K线聚合功能 (从 1m 实时聚合)
- 实现实时价格触发机制 (1m 价格 + 10m/30m 指标)
- 持仓周期简化为 10m/30m
- 优化信号去重逻辑 (5分钟冷却)

### v3.1 (2026-01-10)
- 添加 AI 决策系统 (TradeDecisionService)
- 集成 LanceDB 向量数据库
- 回测脚本支持
