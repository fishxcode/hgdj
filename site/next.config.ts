import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'export',
  images: { unoptimized: true },
  reactStrictMode: true,
  experimental: {
    // lucide-react 是大图标库，只打包用到的图标，减小首屏 JS
    optimizePackageImports: ['lucide-react'],
  },
};

export default nextConfig;
