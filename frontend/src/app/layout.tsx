import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { publicAsset } from '../lib/assets';
import '../styles.css';

export const metadata: Metadata = {
  title: 'Swin-EVDNet · MRI Research Workspace',
  description: 'Swin-EVDNet research workspace for whole-tumour MRI segmentation and evidential uncertainty analysis.',
  icons: { icon: { url: publicAsset('icon.svg'), type: 'image/svg+xml' } },
};
export const viewport: Viewport = { themeColor: '#090909', colorScheme: 'dark', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><head>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
    <link href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700&family=Lato:wght@400;700&family=Spline+Sans+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
  </head><body>{children}</body></html>;
}
