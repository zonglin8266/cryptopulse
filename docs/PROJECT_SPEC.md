# CryptoPulse V4 - 工业级二元期权预测 SaaS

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

---

## 一、核心架构

### 1.1 数据流架构
```
┌─────────────────────────────────────────────────────────────────────┐
│                           OKX API                                    │
│   ccxt.fetchOHLCV() (历史)       okx-api WS (实时)                    │
└───────────────────────────┬─────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────────┐
│                      apps/server (Fastify)                           │
│                                                                      │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────────────┐  │
│  │ MarketSvc   │  │ KlineSqlite │  │ StrategyEngine (统一入口)   │  │
│  │ - WS 实时流 │  │ - 1m K线    │  │ - 因子库                    │  │
│  │ - K线聚合   │  │ - 6个月存储 │  │ - 行情检测                  │  │
│  └─────────────┘  └─────────────┘  │ - 回测引擎                  │  │
│         │                │         └─────────────────────────────┘  │
│         └────────────────┴───────────────────────────────────────┘  │
│                                   │                                  │
│         ┌─────────────────────────┴─────────────────────────┐       │
│         ▼                         ▼                         ▼       │
│  ┌─────────────┐          ┌────────────┐          ┌───────────┐    │
│  │ RegimeCache │          │ Socket.IO  │          │ REST API  │    │
│  │ (SQLite)    │          │ (实时推送) │          │           │    │
│  └─────────────┘          └────────────┘          └───────────┘    │
└─────────────────────────────────────────────────────────────────────┘
```

### 1.2 三大模块统一架构

| 模块 | 用途 | 行情算法 | 冷却机制 |
|------|------|----------|----------|
| **智能挖掘** (GridBacktestService) | 网格搜索最优策略 | `StrategyEngine.classifyRegime()` | 10 bar (10分钟) |
| **深度模拟** (DeepSimService) | 详细回测+AI分析 | `StrategyEngine.classifyRegime()` | 10 bar (10分钟) |
| **实时触发** (ConfigurableStrategyService) | 实时信号生成 | SQLite 缓存读取 | 10分钟同策略 |

---

## 二、数据存储

### 2.1 SQLite 数据库

#### K线数据库 (`data/klines/klines.db`)

**表: `klines_1m`** - 1分钟K线
```sql
CREATE TABLE klines_1m (
  symbol TEXT NOT NULL,      -- 交易对 (如 'BTC-USDT-SWAP')
  time INTEGER NOT NULL,     -- 时间戳 (秒)
  open REAL NOT NULL,        -- 开盘价
  high REAL NOT NULL,        -- 最高价
  low REAL NOT NULL,         -- 最低价
  close REAL NOT NULL,       -- 收盘价
  volume REAL NOT NULL,      -- 成交量
  PRIMARY KEY (symbol, time)
);
CREATE INDEX idx_klines_symbol_time ON klines_1m(symbol, time DESC);
```

**表: `cvd_data`** - CVD累积量
```sql
CREATE TABLE cvd_data (
  symbol TEXT NOT NULL,      -- 交易对
  timeframe TEXT NOT NULL,   -- 时间周期 (如 '1m')
  time INTEGER NOT NULL,     -- 时间戳 (秒)
  value REAL NOT NULL,       -- 单周期CVD
  cumulative REAL NOT NULL,  -- 累积CVD
  PRIMARY KEY (symbol, timeframe, time)
);
```

- **保留时间**: 6个月 (~259,200 条/币种)
- **写入方式**: 缓冲批量写入 (500条/批)
- **路径**: `apps/server/data/klines/klines.db`

#### Tick数据库 (`data/ticks/ticks.db`)

**表: `ticks`** - 逐笔成交
```sql
CREATE TABLE ticks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,          -- 交易对
  timestamp INTEGER NOT NULL,    -- 时间戳 (毫秒)
  price REAL NOT NULL,           -- 成交价
  volume REAL NOT NULL,          -- 成交量
  is_buyer_maker INTEGER NOT NULL -- 1=卖方主动, 0=买方主动
);
CREATE INDEX idx_ticks_symbol_time ON ticks(symbol, timestamp);
```

- **保留时间**: 3天
- **用途**: CVD计算、实时价格更新
- **路径**: `apps/server/data/ticks/ticks.db`

#### 行情缓存数据库 (`apps/regime-service/data/regime_cache.db`)

**表: `regime_cache`** - 行情状态缓存
```sql
CREATE TABLE regime_cache (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,          -- 交易对 (如 'BTC-USDT-SWAP')
  timestamp INTEGER NOT NULL,    -- 时间戳 (秒)
  timeframe TEXT DEFAULT '1h',   -- 时间帧
  regime TEXT NOT NULL,          -- 行情 (BULLISH/BEARISH/SIDEWAYS)
  regime_cn TEXT,                -- 中文名称
  color TEXT,                    -- 颜色代码
  confidence REAL DEFAULT 0.5,   -- 置信度 (0-1)
  state INTEGER DEFAULT 0,       -- 状态
  direction TEXT DEFAULT 'NEUTRAL', -- 方向
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(symbol, timestamp)
);
CREATE INDEX idx_regime_cache_lookup ON regime_cache(symbol, timestamp DESC);
```

- **更新频率**: 每1分钟写入
- **Docker路径**: `/app/regime-data/regime_cache.db`
- **本地路径**: `apps/regime-service/data/regime_cache.db`

### 2.2 LanceDB 向量数据库

**路径**: `apps/server/data/trades/trade_decisions.lance`

**表: `trade_decisions`** - AI交易决策
```typescript
interface VectorRecord {
  id: string;                // 唯一ID
  vector: number[];          // 8维特征向量
  timestamp: number;         // 时间戳
  symbol: string;            // 交易对
  duration: string;          // 持仓时间 (10m/30m)
  direction: string;         // 方向 (CALL/PUT)
  signalType: string;        // 信号类型
  entryPrice: number;        // 入场价
  exitPrice: number;         // 出场价
  result: string;            // 结果 (WIN/LOSS/PENDING)
  regime: string;            // 行情
  rsi: number;               // RSI值
  cvd: number;               // CVD值
  bollingerPosition: string; // BB位置
  aiApproved: number;        // AI是否批准 (0/1)
  aiConfidence: number;      // AI置信度
  aiReason: string;          // AI理由
  reviewSummary: string;     // 复盘摘要
  reviewLessons: string;     // 经验教训
  textSummary: string;       // 文本摘要
  strategyId: string;        // 策略ID
  session: string;           // 交易时段
  source: string;            // 来源 (backtest/realtime)
}
```

**特征向量 (8维)**:
- `[0]` RSI 归一化 (0-1)
- `[1]` CVD 符号 (-1, 0, 1)
- `[2]` 布林带位置 (-1 下轨, 0 中轨, 1 上轨)
- `[3]` 交易方向 (1 CALL, -1 PUT)
- `[4-7]` 市场状态 one-hot (BULLISH, BEARISH, SIDEWAYS, VOLATILE)

### 2.3 Redis

**用途**: 冷却状态持久化、实时数据缓存

**Key 结构**:
```
cryptopulse:cooldown:global           # 全局冷却时间戳
cryptopulse:cooldown:symbol:{symbol}  # 币种冷却状态 (JSON)
cryptopulse:MARKET:REGIME             # 当前行情状态
```

---

## 三、行情检测算法

### 3.1 统一算法 (StrategyEngine.classifyRegime)

所有模块使用相同的行情检测算法，配置在 `config/regime.ts`:

```typescript
export const REGIME_CONFIG = {
  method: 'indicator',           // 使用指标法
  lookbackDaysForQuantile: 14,   // 分位数回看天数
  minDwellBars: 4,               // 最短驻留 (防抖)
  trendUpPct: 0.60,              // 上涨趋势阈值 (60%分位)
  trendDownPct: 0.40,            // 下跌趋势阈值 (40%分位)
  highVolPct: 0.75,              // 高波动阈值
  extremeUpPct: 0.85,            // 极端上涨阈值
  extremeDownPct: 0.15,          // 极端下跌阈值
  fourHourOpposePct: 0.6,        // 4H反向降级阈值
};
```

**算法核心**:
1. **数据源**: 1H K线 (聚合自1m)
2. **指标计算**:
   - 20期动量 (M20): `(close[i] - close[i-20]) / close[i-20]`
   - EMA20/EMA50 交叉
   - KER效率系数: `|价格变化| / 波动累积`
3. **分类逻辑**:
   - BULLISH: M20 >= 60%分位 && EMA20 > EMA50 && KER >= 阈值
   - BEARISH: M20 <= 40%分位 && EMA20 < EMA50 && KER >= 阈值
   - SIDEWAYS: 其他情况
4. **稳定机制**:
   - 3根投票 (最近3根1H K线多数决)
   - 最短驻留 (4根1H K线才能切换状态)
   - 4H反向降级 (4H动量反向时降级为震荡)

### 3.2 实时行情更新

- **RegimeService**: 每1分钟执行 `analyzeRegime()` 并写入 SQLite
- **实时触发**: 每5秒从 SQLite 读取最新行情

---

## 四、信号冷却机制

### 4.1 冷却配置 (app.ts)

```typescript
const SAME_STRATEGY_COOLDOWN_MS = 10 * 60 * 1000;  // 同一策略: 10分钟
const DIFF_STRATEGY_COOLDOWN_MS = 5 * 60 * 1000;   // 不同策略: 5分钟 (同币种)
const GLOBAL_COOLDOWN_MS = 5 * 60 * 1000;          // 全局冷却 (跨币种): 5分钟
```

### 4.2 回测冷却 (StrategyEngine.backtest)

```typescript
backtest(ctx, signalFn, holdBars = 10, cooldownBars = 10)
// cooldownBars = 10 表示 10根1m K线 = 10分钟冷却
```

### 4.3 去重机制

- 同一根K线 + 同一方向 = 不重复触发
- 冷却期内跳过信号
- 冷却状态持久化到 Redis (防止服务重启失效)

---

## 五、技术栈

### 后端 (apps/server)

| 类别 | 包名 | 用途 |
|------|------|------|
| API 交互 | `ccxt` | 拉取历史 K 线 (OKX) |
| WebSocket | `okx-api` | OKX 官方库，实时流 |
| K线存储 | `better-sqlite3` | 1m K线 SQLite 存储 |
| 技术指标 | `technicalindicators` | RSI, BB, EMA, MACD, ATR, Stochastic, ADX, CCI, Williams%R |
| 数据结构 | `denque` | 高性能双端队列 |
| 缓存 | `redis` | 冷却状态持久化 |
| HTTP | `fastify` | Web 框架 |
| WebSocket | `socket.io` | 前端实时推送 |
| 向量数据库 | `@lancedb/lancedb` | AI决策历史 + 相似搜索 |
| AI | `DeepSeek API` | 交易决策 + 复盘分析 |
| 日志 | `winston` | 结构化日志 |

### 前端 (apps/web)

| 类别 | 包名 | 用途 |
|------|------|------|
| 框架 | `next` | React SSR |
| 图表 | `lightweight-charts` | TradingView 图表 |
| WebSocket | `socket.io-client` | 实时数据接收 |
| 状态 | `zustand` | 状态管理 |
| 样式 | `tailwindcss` | 原子化 CSS |

---

## 六、核心服务

### 6.1 StrategyEngine (策略引擎)

**唯一入口**: 所有策略逻辑的统一实现

```typescript
// 构建上下文 (包含所有指标 + 行情 + 时段)
const ctx = strategyEngine.buildContext(candles);

// 获取因子库
const factorLib = strategyEngine.getFactorLibrary(ctx);

// 解析策略字符串
const signalFn = strategyEngine.parseStrategy(composition, ctx);

// 执行回测
const result = strategyEngine.backtest(ctx, signalFn, holdBars, cooldownBars);

// 分类行情
const regimeMap = strategyEngine.classifyRegime(c1h, c4h);
```

**因子库**: 100+ 技术因子
- RSI系列: RSI_OVERSOLD, RSI_OVERBOUGHT, RSI_REVERSAL_UP/DOWN
- BB系列: BB_LOWER, BB_UPPER, BB_NARROW, BB_SQUEEZE
- 动量系列: MOM_PUMP, MOM_DUMP, MOM_STRONG_UP/DOWN
- K线形态: PIN_SHORT, PIN_LONG, ENGULF_BULL/BEAR, DOJI
- 支撑阻力: NEAR_HIGH, NEAR_LOW
- 更多: MACD, ADX, CCI, Williams%R, Stochastic, PSAR, OBV, VWAP, Fibonacci

### 6.2 ConfigurableStrategyService (实时触发)

```typescript
// 实时分析 - 每秒调用
const signal = ConfigurableStrategyService.analyzeRealtime({
  symbol: 'BTCUSDT',
  realtimePrice: 105000,
  holdingPeriod: '10m',
  regime: 'SIDEWAYS',
});
```

### 6.3 GridBacktestService (智能挖掘)

```typescript
// 网格搜索最优策略
const results = await gridBacktestService.run({
  symbol: 'BTC-USDT-SWAP',
  days: 30,
  params: { /* 搜索参数 */ },
});
```

### 6.4 DeepSimService (深度模拟)

```typescript
// 详细回测
const result = await deepSimService.run({
  symbol: 'BTC-USDT-SWAP',
  startDate: '2026-01-01',
  endDate: '2026-01-17',
  strategy: { composition, params, factorCount },
  holdBars: 10,
});

// AI决策
const decision = await deepSimService.getAIDecision(trade);

// AI复盘
const review = await deepSimService.getAIReview(trade);
```

---

## 七、环境变量

```env
# Redis
REDIS_URL=redis://localhost:6379

# Server
PORT=3005
NODE_ENV=development

# AI
DEEPSEEK_API_KEY=sk-xxx

# 日志
LOG_LEVEL=info

# 前端
NEXT_PUBLIC_API_URL=http://localhost:3005
NEXT_PUBLIC_WS_URL=http://localhost:3005
```

---

## 八、Docker 配置

### docker-compose.yml
```yaml
server:
  volumes:
    - ./apps/server/src:/app/src           # 代码热更新
    - ./apps/server/data:/app/data         # K线 + LanceDB
    - ./apps/regime-service/data:/app/regime-data  # 行情缓存
  ports:
    - "3005:3005"
```

### 数据目录
```
apps/server/data/
├── klines/klines.db          # K线数据库
├── ticks/ticks.db            # Tick数据库
└── trades/trade_decisions.lance/  # LanceDB

apps/regime-service/data/
└── regime_cache.db           # 行情缓存
```

---

## 九、常用脚本

```bash
cd apps/server

# 重新计算历史行情
npx tsx src/scripts/recalc-regime-cache.ts

# 智能挖掘 (网格搜索)
npx tsx src/scripts/grid-backtest.ts

# 深度模拟
npx tsx src/scripts/deep-sim.ts
```

---

*文档版本: v4.0*
*更新时间: 2026-01-18*
