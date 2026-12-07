import type { Metadata } from 'next';
import { SITE_URL } from '@/lib/site-url';

export const metadata: Metadata = {
  title: 'Track Your Order | CozyCorobes UK',
  description:
    'Check the real-time dispatch and Royal Mail delivery progress of your CozyCorobes heated robe or loungewear order.',
  alternates: {
    canonical: '/track-order',
  },
  openGraph: {
    title: 'Track Your Order | CozyCorobes UK',
    description:
      'Check the real-time dispatch and Royal Mail delivery progress of your CozyCorobes heated robe or loungewear order.',
    url: `${SITE_URL}/track-order`,
    type: 'website',
    images: [
      {
        url: `${SITE_URL}/images/hero_heated_robe.jpg`,
        width: 1200,
        height: 630,
        alt: 'Track Your CozyCorobes Order',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Track Your Order | CozyCorobes UK',
    description:
      'Check the real-time dispatch and Royal Mail delivery progress of your CozyCorobes order.',
    images: [`${SITE_URL}/images/hero_heated_robe.jpg`],
  },
};

export default function TrackOrderLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
