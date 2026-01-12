# CryptoPulse 部署指南

## 目录
- [快速开始](#快速开始)
- [服务器要求](#服务器要求)
- [部署方式](#部署方式)
- [GitHub Actions CI/CD](#github-actions-cicd)
- [手动部署](#手动部署)
- [SSL 配置](#ssl-配置)
- [监控与维护](#监控与维护)
- [故障排查](#故障排查)

---

## 快速开始

### 1. 初始化服务器
```bash
# 上传并运行初始化脚本
scp scripts/setup-server.sh root@your-server:/tmp/
ssh root@your-server "chmod +x /tmp/setup-server.sh && /tmp/setup-server.sh"
```

### 2. 配置 GitHub Secrets
在 GitHub 仓库 Settings → Secrets and variables → Actions 中添加:

| Secret 名称 | 说明 | 示例值 |
|------------|------|--------|
| `SERVER_HOST` | 服务器 IP 或域名 | `123.456.78.90` |
| `SERVER_USER` | SSH 用户名 | `deployer` |
| `SERVER_SSH_KEY` | SSH 私钥内容 | `-----BEGIN OPENSSH PRIVATE KEY-----...` |
| `SERVER_PORT` | SSH 端口 (可选) | `22` |
| `DEEPSEEK_API_KEY` | DeepSeek API 密钥 | `sk-xxx` |
| `NEXT_PUBLIC_WS_URL` | WebSocket 地址 | `https://your-domain.com` |
| `NEXT_PUBLIC_API_URL` | API 地址 | `https://your-domain.com` |

### 3. 推送代码触发部署
```bash
git add .
git commit -m "Initial deployment"
git push origin main
```

---

## 服务器要求

### 最低配置
- **CPU**: 2 核
- **内存**: 4 GB
- **存储**: 40 GB SSD
- **系统**: Ubuntu 22.04 LTS

### 推荐配置
- **CPU**: 4 核
- **内存**: 8 GB
- **存储**: 80 GB SSD
- **带宽**: 10 Mbps+

### 端口要求
| 端口 | 服务 | 说明 |
|------|------|------|
| 22 | SSH | 远程管理 |
| 80 | HTTP | Web 访问 |
| 443 | HTTPS | 加密 Web 访问 |

---

## 部署方式

### 方式一: GitHub Actions 自动部署 (推荐)

每次 push 到 `main` 分支时自动触发:
1. 构建 Docker 镜像
2. 推送到 GitHub Container Registry
3. SSH 到服务器拉取并重启

### 方式二: 手动部署

```bash
# 1. 登录服务器
ssh deployer@your-server

# 2. 进入项目目录
cd /opt/cryptopulse

# 3. 拉取最新镜像
docker-compose -f docker-compose.prod.yml pull

# 4. 重启服务
docker-compose -f docker-compose.prod.yml up -d

# 5. 查看日志
docker-compose -f docker-compose.prod.yml logs -f
```

---

## GitHub Actions CI/CD

### 工作流程

```
push to main
    │
    ▼
┌─────────────────┐
│   Build Job     │
│  - npm install  │
│  - npm test     │
│  - docker build │
│  - docker push  │
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│   Deploy Job    │
│  - SSH 连接     │
│  - docker pull  │
│  - docker up    │
│  - health check │
└─────────────────┘
```

### 手动触发部署

1. 访问 GitHub 仓库 → Actions 标签
2. 选择 "Build and Deploy" 工作流
3. 点击 "Run workflow"
4. 选择环境并执行

---

## 手动部署

### 首次部署

```bash
# 1. 在服务器创建目录
ssh deployer@your-server
mkdir -p /opt/cryptopulse/nginx/ssl
mkdir -p /opt/cryptopulse/nginx/logs

# 2. 上传配置文件 (从本地执行)
scp docker-compose.prod.yml deployer@your-server:/opt/cryptopulse/
scp -r nginx deployer@your-server:/opt/cryptopulse/

# 3. 创建环境变量文件
ssh deployer@your-server
cd /opt/cryptopulse
cat > .env << EOF
DEEPSEEK_API_KEY=your-deepseek-api-key
DOCKER_REGISTRY=ghcr.io
IMAGE_TAG=latest
EOF

# 4. 登录 GitHub Container Registry
echo "YOUR_GITHUB_TOKEN" | docker login ghcr.io -u YOUR_USERNAME --password-stdin

# 5. 拉取并启动
docker-compose -f docker-compose.prod.yml pull
docker-compose -f docker-compose.prod.yml up -d
```

### 更新部署

```bash
cd /opt/cryptopulse
docker-compose -f docker-compose.prod.yml pull
docker-compose -f docker-compose.prod.yml up -d
docker image prune -f  # 清理旧镜像
```

---

## SSL 配置

### 使用 Let's Encrypt (免费)

```bash
# 1. 安装 certbot
apt-get install certbot

# 2. 停止 nginx (释放 80 端口)
docker-compose -f docker-compose.prod.yml stop nginx

# 3. 获取证书
certbot certonly --standalone -d your-domain.com

# 4. 复制证书
cp /etc/letsencrypt/live/your-domain.com/fullchain.pem /opt/cryptopulse/nginx/ssl/
cp /etc/letsencrypt/live/your-domain.com/privkey.pem /opt/cryptopulse/nginx/ssl/

# 5. 修改 nginx.conf 启用 HTTPS (取消注释相关配置)

# 6. 重启服务
docker-compose -f docker-compose.prod.yml up -d
```

### 自动续期

```bash
# 添加 crontab 任务
crontab -e

# 添加以下行 (每月 1 日凌晨 3 点续期)
0 3 1 * * certbot renew --quiet && cp /etc/letsencrypt/live/your-domain.com/*.pem /opt/cryptopulse/nginx/ssl/ && docker restart cryptopulse-nginx
```

---

## 监控与维护

### 查看服务状态

```bash
# 所有容器状态
docker-compose -f docker-compose.prod.yml ps

# 健康检查
curl http://localhost/api/health
```

### 查看日志

```bash
# 所有服务日志
docker-compose -f docker-compose.prod.yml logs -f

# 单个服务日志
docker logs cryptopulse-server -f --tail 100
docker logs cryptopulse-web -f --tail 100
docker logs cryptopulse-nginx -f --tail 100
```

### 资源监控

```bash
# 容器资源使用
docker stats

# 系统资源
htop
```

### 数据备份

```bash
# 备份 Redis 数据
docker exec cryptopulse-redis redis-cli BGSAVE
docker cp cryptopulse-redis:/data/dump.rdb ./backup/

# 备份 LanceDB 数据
docker cp cryptopulse-server:/app/data ./backup/server-data/
```

---

## 故障排查

### 常见问题

#### 1. 容器启动失败

```bash
# 查看详细日志
docker logs cryptopulse-server --tail 100

# 检查资源
docker stats --no-stream
df -h  # 磁盘空间
free -h  # 内存
```

#### 2. WebSocket 连接失败

```bash
# 检查 nginx 配置
docker exec cryptopulse-nginx nginx -t

# 检查 server 健康
curl http://localhost:3005/api/health
```

#### 3. Redis 连接失败

```bash
# 检查 Redis 状态
docker exec cryptopulse-redis redis-cli ping

# 重启 Redis
docker restart cryptopulse-redis
```

### 紧急回滚

```bash
# 回滚到上一个版本
docker-compose -f docker-compose.prod.yml down
export IMAGE_TAG=<previous-commit-sha>
docker-compose -f docker-compose.prod.yml up -d
```

### 完全重置

```bash
# 停止所有服务
docker-compose -f docker-compose.prod.yml down -v

# 清理所有数据 (谨慎!)
docker system prune -a --volumes

# 重新部署
docker-compose -f docker-compose.prod.yml up -d
```

---

## 联系方式

如有问题，请提交 GitHub Issue 或联系维护人员。
