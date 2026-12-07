import type { Metadata } from 'next';
import { SITE_URL } from '@/lib/site-url';

export const metadata: Metadata = {
  title: 'Contact Us | CozyCorobes Customer Support',
  description:
    'Send our team a message on our contact form — we reply within minutes. Connected directly to our admin desk for order help, heating advice, and returns.',
  alternates: {
    canonical: '/contact',
  },
  openGraph: {
    title: 'Contact Us | CozyCorobes Customer Support',
    description:
      'Send our team a message on our contact form — we reply within minutes for order help, heating advice, and returns.',
    url: `${SITE_URL}/contact`,
    type: 'website',
    images: [
      {
        url: `${SITE_URL}/images/hero_heated_robe.jpg`,
        width: 1200,
        height: 630,
        alt: 'Contact CozyCorobes Customer Support',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Contact Us | CozyCorobes Customer Support',
    description:
      'Contact CozyCorobes UK customer care for order help, heating advice, and returns.',
    images: [`${SITE_URL}/images/hero_heated_robe.jpg`],
  },
};

export default function ContactLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
