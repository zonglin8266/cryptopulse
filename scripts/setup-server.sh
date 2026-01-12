#!/bin/bash
# ============================================
# CryptoPulse 服务器初始化脚本
# ============================================
# 使用方法: 
#   chmod +x setup-server.sh && ./setup-server.sh
# ============================================

set -e

echo "🚀 开始初始化 CryptoPulse 服务器..."

# 颜色定义
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

print_status() {
    echo -e "${GREEN}[✓]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[!]${NC} $1"
}

print_error() {
    echo -e "${RED}[✗]${NC} $1"
}

# 检查是否为 root
if [[ $EUID -ne 0 ]]; then
    print_error "请使用 root 权限运行此脚本"
    exit 1
fi

# 更新系统
echo ""
echo "📦 更新系统包..."
apt-get update && apt-get upgrade -y
print_status "系统更新完成"

# 安装必要工具
echo ""
echo "🔧 安装必要工具..."
apt-get install -y \
    curl \
    wget \
    git \
    vim \
    htop \
    ufw \
    fail2ban \
    certbot \
    python3-certbot-nginx
print_status "工具安装完成"

# 安装 Docker
echo ""
echo "🐳 安装 Docker..."
if ! command -v docker &> /dev/null; then
    curl -fsSL https://get.docker.com | sh
    systemctl enable docker
    systemctl start docker
    print_status "Docker 安装完成"
else
    print_status "Docker 已安装"
fi

# 安装 Docker Compose
echo ""
echo "📦 安装 Docker Compose..."
if ! command -v docker-compose &> /dev/null; then
    curl -L "https://github.com/docker/compose/releases/latest/download/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose
    chmod +x /usr/local/bin/docker-compose
    print_status "Docker Compose 安装完成"
else
    print_status "Docker Compose 已安装"
fi

# 创建应用目录
echo ""
echo "📁 创建应用目录..."
mkdir -p /opt/cryptopulse
mkdir -p /opt/cryptopulse/nginx/ssl
mkdir -p /opt/cryptopulse/nginx/logs
print_status "目录创建完成"

# 配置防火墙
echo ""
echo "🔥 配置防火墙..."
ufw default deny incoming
ufw default allow outgoing
ufw allow ssh
ufw allow http
ufw allow https
ufw --force enable
print_status "防火墙配置完成"

# 配置 fail2ban
echo ""
echo "🛡️ 配置 fail2ban..."
systemctl enable fail2ban
systemctl start fail2ban
print_status "fail2ban 配置完成"

# 创建部署用户 (非 root)
echo ""
echo "👤 创建部署用户..."
if ! id "deployer" &>/dev/null; then
    useradd -m -s /bin/bash deployer
    usermod -aG docker deployer
    print_status "deployer 用户创建完成"
else
    print_status "deployer 用户已存在"
fi

# 设置目录权限
chown -R deployer:deployer /opt/cryptopulse

# 输出后续步骤
echo ""
echo "============================================"
echo -e "${GREEN}✅ 服务器初始化完成！${NC}"
echo "============================================"
echo ""
echo "后续步骤:"
echo ""
echo "1. 配置 SSH 密钥:"
echo "   mkdir -p /home/deployer/.ssh"
echo "   echo 'YOUR_PUBLIC_KEY' >> /home/deployer/.ssh/authorized_keys"
echo "   chmod 700 /home/deployer/.ssh"
echo "   chmod 600 /home/deployer/.ssh/authorized_keys"
echo "   chown -R deployer:deployer /home/deployer/.ssh"
echo ""
echo "2. 上传 docker-compose.prod.yml 和 nginx 配置到 /opt/cryptopulse"
echo ""
echo "3. 创建 .env 文件:"
echo "   cd /opt/cryptopulse"
echo "   cat > .env << EOF"
echo "   DEEPSEEK_API_KEY=your-api-key"
echo "   DOCKER_REGISTRY=ghcr.io"
echo "   IMAGE_TAG=latest"
echo "   EOF"
echo ""
echo "4. (可选) 配置 SSL 证书:"
echo "   certbot certonly --standalone -d your-domain.com"
echo "   cp /etc/letsencrypt/live/your-domain.com/fullchain.pem /opt/cryptopulse/nginx/ssl/"
echo "   cp /etc/letsencrypt/live/your-domain.com/privkey.pem /opt/cryptopulse/nginx/ssl/"
echo ""
echo "5. 启动服务:"
echo "   cd /opt/cryptopulse"
echo "   docker-compose -f docker-compose.prod.yml up -d"
echo ""
