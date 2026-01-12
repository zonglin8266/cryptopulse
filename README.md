# CryptoPulse V3

> 工业级二元期权预测 SaaS - 基于 CVD 与多指标组合策略

## 🚀 快速开始

### 前置要求

- Docker Desktop
- 或 Node.js >= 20 + Redis

### 方式一：Docker 部署（推荐）

```bash
# 启动所有服务 (Redis + Server + Web)
docker-compose up -d

# 查看日志
docker-compose logs -f

# 重建并启动
docker-compose up -d --build

# 停止所有服务
docker-compose down
```

### 方式二：本地开发

```bash
# 安装依赖
npm install

# 启动 Redis (Docker)
docker run -d --name cryptopulse-redis -p 6379:6379 redis:7-alpine

# 启动后端
cd apps/server && npm run dev

# 启动前端 (新终端)
cd apps/web && npm run dev
```

### 访问

- 前端: http://localhost:3006
- API: http://localhost:3005/api/health

## 📁 项目结构

```
cryptopulse/
├── docker-compose.yml    # Docker 编排配置
├── apps/
│   ├── server/            # 后端服务 (Fastify + Socket.IO)
│   │   ├── Dockerfile
│   │   ├── .env           # DeepSeek API Key
│   │   └── src/
│   │       ├── services/
│   │       │   ├── MarketService.ts     # 多周期数据引擎 (ccxt + tiagosiebler/binance)
│   │       │   ├── IndicatorService.ts  # 技术指标 + 变色龙策略
│   │       │   ├── StrategyService.ts   # 信号生成引擎
│   │       │   ├── RegimeService.ts     # AI 市场状态分析 (DeepSeek V3)
│   │       │   ├── PerformanceService.ts # 胜率追踪引擎
│   │       │   ├── LLMService.ts        # AI 信号验证 (OpenAI)
│   │       │   ├── SmartTraderService.ts # RAG 交易记忆 (LanceDB)
│   │       │   └── RedisService.ts      # 数据持久化
│   │       ├── config/       # 配置文件
│   │       └── types/        # TypeScript 类型
│   │
│   └── web/               # 前端应用 (Next.js 14)
│       ├── Dockerfile
│       └── src/
│           ├── components/    # React 组件
│           ├── hooks/         # 自定义 Hooks
│           └── stores/        # Zustand 状态管理
│
└── packages/
    └── shared/            # 共享类型定义
```

## 🔧 技术栈

### 后端
- **Fastify** - 高性能 HTTP 框架
- **Socket.IO** - 实时双向通信 (1秒广播)
- **ccxt** - 统一加密货币交易 API (历史数据)
- **tiagosiebler/binance** - WebSocket 客户端 (自动心跳 + 自动重连)
- **technicalindicators** - 技术指标计算库
- **denque** - 高性能双端队列
- **Winston** - 日志系统
- **DeepSeek V3** - AI 市场状态分析
- **LanceDB** - 向量数据库 (RAG 交易记忆)

### 前端
- **Next.js 14** - React 框架
- **Lightweight Charts** - TradingView 开源图表
- **Zustand** - 状态管理
- **Socket.IO Client** - 实时数据接收
- **Tailwind CSS** - 样式框架
- **Framer Motion** - 动画库

## 📊 策略说明

### 支持的时间周期

- **1m** - 1分钟期权 (最严格 RSI: 25/75)
- **5m** - 5分钟期权 (RSI: 30/70)
- **15m** - 15分钟期权 (RSI: 35/65)
- **30m** - 30分钟期权 (最宽松 RSI: 35/65)

### 三种风险偏好（变色龙策略）

- **CONSERVATIVE** - 保守型，需要更多确认条件
- **BALANCED** - 平衡型，默认策略
- **AGGRESSIVE** - 激进型，更低的信号门槛

### AI 市场状态分析

由 DeepSeek V3 每 15 分钟分析一次，识别市场状态：

- **BULLISH** - 多头市场
- **BEARISH** - 空头市场
- **SIDEWAYS** - 震荡市场
- **VOLATILE** - 高波动市场

### 使用的指标

1. **CVD (Cumulative Volume Delta)** - 累计成交量差值
2. **RSI (14)** - 相对强弱指标
3. **Bollinger Bands (20, 2)** - 布林带
4. **EMA (9/21/50)** - 指数移动平均线

## 🌐 API 接口

### REST API

```
GET /api/health              # 健康检查
GET /api/history?timeframe=5m # 获取历史数据
GET /api/signal?timeframe=5m  # 获取当前信号
GET /api/regime/status       # 市场状态
GET /api/strategies          # 变色龙策略分析
GET /api/stats/performance   # 胜率统计
GET /api/smarttrader/status  # RAG 服务状态
```

### WebSocket Events

```typescript
// Server → Client
init    // 初始化数据 (包含 1000 根历史 K 线)
update  // 实时更新 (1秒)
signal  // 新信号 (含 AI 验证)

// Client → Server
subscribe   // 订阅交易对
```

## ⚙️ 环境变量

### apps/server/.env

```env
# DeepSeek API (AI 市场分析)
DEEPSEEK_API_KEY=sk-xxx

# OpenAI API (可选，用于 LLM 验证和 SmartTrader)
OPENAI_API_KEY=sk-xxx
```

### Docker 环境变量 (docker-compose.yml)

```env
# Redis (Docker 内部通信)
REDIS_URL=redis://redis:6379

# 服务端口
PORT=3005          # 后端
NEXT_PORT=3006     # 前端
```

## 📝 开发计划

- [x] 基础架构 (Turborepo + Docker)
- [x] 数据获取 (ccxt + tiagosiebler/binance)
- [x] CVD 计算 (多周期独立累加)
- [x] 技术指标 (RSI, Bollinger, EMA)
- [x] 策略引擎 (变色龙策略)
- [x] Socket.IO 实时推送 (1秒广播)
- [x] 前端图表 (Lightweight Charts)
- [x] 多周期支持 (1m/5m/15m/30m)
- [x] AI 市场状态分析 (DeepSeek V3)
- [x] 胜率追踪引擎
- [x] Docker 部署
- [ ] 多交易对支持
- [ ] 声音/推送通知
- [ ] 策略参数调优界面

## 📜 License

MIT

