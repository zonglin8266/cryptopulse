FROM node:20-slim

WORKDIR /app

# 安装 duckdb 编译依赖
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ && \
    rm -rf /var/lib/apt/lists/*

# 安装 pnpm
RUN corepack enable && corepack prepare pnpm@latest --activate

# 复制 package 文件
COPY package.json ./

# 安装依赖 (使用 legacy-peer-deps 解决依赖冲突)
RUN npm install --legacy-peer-deps

# 复制源代码
COPY src ./src
COPY tsconfig.json ./
COPY .env ./

# 暴露端口
EXPOSE 3005

# 使用 tsx watch 运行（开发模式，支持热更新）
CMD ["npx", "tsx", "watch", "src/index.ts"]
