/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ['lightweight-charts'],
  // 生产环境使用 standalone 模式优化 Docker 镜像
  output: 'standalone',
};

module.exports = nextConfig;
