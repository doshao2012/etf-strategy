import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: '策略金库',
    short_name: '策略金库',
    description:
      '多策略信号台 · A股 / 美股 / 资金面：趋势轮动、均值回归、超跌反弹、美股MA200、市场情绪、国家队监控，多角度给出当前该往哪走。',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#eef2f7',
    theme_color: '#6366f1',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}
