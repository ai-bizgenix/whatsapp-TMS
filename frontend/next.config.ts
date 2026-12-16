import type { NextConfig } from 'next';
import { isolatedApiUpstream } from './isolation.config';
import { configuredApiUpstream } from './api-upstream';

const isolatedUpstream = isolatedApiUpstream();
const devTunnelHost = process.env.NODE_ENV === 'development'
  ? process.env.TMS_DEV_TUNNEL_HOST?.trim()
  : undefined;

const nextConfig: NextConfig = {
  ...(isolatedUpstream ? { distDir: '.next-isolated' } : {}),
  allowedDevOrigins: ['192.168.1.20', ...(devTunnelHost ? [devTunnelHost] : [])],
  devIndicators: false,
  reactCompiler: true,
  async headers() {
    return [{ source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache' }] }];
  },
  async rewrites() {
    if (isolatedUpstream) {
      return [{ source: '/api/:path*', destination: `${isolatedUpstream}/:path*` }];
    }
    return [
      {
        source: '/api/:path*',
        destination: `${configuredApiUpstream(process.env)}/:path*`,
      },
    ];
  },
};

export default nextConfig;
