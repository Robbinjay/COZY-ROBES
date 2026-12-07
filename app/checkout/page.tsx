import React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import CheckoutForm from '@/components/CheckoutForm';
import { ArrowLeft, ShieldCheck, Coins } from 'lucide-react';

export const metadata: Metadata = {
  title: 'Secure Checkout | CozyCorobes',
  description: 'Complete your CozyCorobes heated robe purchase with fast, 256-bit encrypted checkout.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function CheckoutPage() {
  return (
    <div className="bg-[#FAF8F5] min-h-screen py-8 sm:py-12">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Navigation & Header */}
        <div className="flex items-center justify-between mb-8 pb-4 border-b border-[#EAE3D9]">
          <Link
            href="/cart"
            className="text-xs font-semibold text-[#5C554F] hover:text-[#2B2623] flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to Bag</span>
          </Link>

          <div className="flex items-center gap-1.5 text-xs text-[#3C6E47] font-semibold">
            <ShieldCheck className="w-4 h-4" />
            <span>256-Bit SSL Encrypted Checkout</span>
          </div>
        </div>

        <div className="mb-6">
          <h1 className="font-serif text-3xl font-bold text-[#2B2623]">
            Checkout
          </h1>
        </div>

        {/* Christmas Season 15% OFF Cryptocurrency Announcement */}
        <div className="mb-8 bg-gradient-to-r from-[#14532D] via-[#166534] to-[#991B1B] border border-[#FBBF24]/80 text-white px-5 py-4 rounded-sm shadow-sm flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-full bg-[#FBBF24]/20 border border-[#FBBF24]/60 flex items-center justify-center shrink-0 text-[#FDE68A]">
            <Coins className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-widest text-[#FDE68A]">
              🎄 Christmas Crypto Announcement
            </p>
            <p className="text-xs sm:text-sm font-bold leading-snug mt-0.5">
              Enjoy{' '}
              <span className="text-[#FDE68A] underline decoration-[#FBBF24] underline-offset-2">
                15% OFF
              </span>{' '}
              automatically on all orders paid with Cryptocurrency (BTC, USDT, ETH, USDC) this
              Christmas season! Select Cryptocurrency below to apply.
            </p>
          </div>
        </div>

        <CheckoutForm />

      </div>
    </div>
  );
}
