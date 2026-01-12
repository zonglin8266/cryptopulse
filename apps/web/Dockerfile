FROM node:20-alpine

WORKDIR /app

# 复制 package 文件
COPY package.json ./

# 安装依赖
RUN npm install

# 复制源代码和配置
COPY src ./src
COPY next.config.js ./
COPY tsconfig.json ./
COPY postcss.config.js ./
COPY tailwind.config.js ./

# 设置环境变量（Docker 内部通信用 server 容器名）
ENV NEXT_PUBLIC_WS_URL=http://localhost:3005
ENV NEXT_PUBLIC_API_URL=http://localhost:3005

# 暴露端口
EXPOSE 3006

# 开发模式运行
CMD ["npm", "run", "dev"]
