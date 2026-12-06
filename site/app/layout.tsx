import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '黄果短剧',
  description:
    '黄果短剧 —— 覆盖黄果原创、短剧、漫剧与专题，海量高清剧集在线观看。',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN" className="dark">
      <body>{children}</body>
    </html>
  );
}
