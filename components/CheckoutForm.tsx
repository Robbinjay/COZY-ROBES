'use client';

import React, { useState, useEffect, useCallback, Suspense } from 'react';
import Image from 'next/image';
import { useStore } from '@/lib/store-context';
import { useRouter, useSearchParams } from 'next/navigation';
import { formatPrice, getWhatsAppCartOrderUrl, WHATSAPP_PHONE_DISPLAY } from '@/lib/utils';
import {
  ShoppingBag,
  MapPin,
  CreditCard,
  Lock,
  ShieldCheck,
  Landmark,
  Coins,
  MessageCircle,
  Sparkles,
  Truck,
  Loader2,
  AlertCircle,
  Copy,
  Check,
  Clock,
  RefreshCw,
} from 'lucide-react';
import QRCode from 'qrcode';

type PaymentMethod = 'bank_transfer' | 'crypto' | 'paystack_card';
type ShippingMethodType = 'standard' | 'express' | 'ultrafast' | 'international';
type CryptoCoin = 'usdt-trc20' | 'btc' | 'eth' | 'usdc';

declare global {
  interface Window {
    PaystackPop?: new () => {
      resumeTransaction: (
        accessCode: string,
        callbacks?: {
          onSuccess?: (transaction: { reference?: string }) => void;
          onCancel?: () => void;
          onLoad?: () => void;
          onError?: (error: { message?: string }) => void;
        }
      ) => void;
      newTransaction?: (options: Record<string, unknown>) => void;
    };
  }
}

function loadPaystackInlineScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (typeof window.PaystackPop === 'function') return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://js.paystack.co/v2/inline.js"]'
    );
    if (existing) {
      const check = setInterval(() => {
        if (typeof window.PaystackPop === 'function') {
          clearInterval(check);
          resolve(true);
        }
      }, 100);
      setTimeout(() => {
        clearInterval(check);
        resolve(typeof window.PaystackPop === 'function');
      }, 4500);
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://js.paystack.co/v2/inline.js';
    script.async = true;
    const timeout = setTimeout(() => resolve(false), 5000);
    script.onload = () => {
      clearTimeout(timeout);
      resolve(typeof window.PaystackPop === 'function');
    };
    script.onerror = () => {
      clearTimeout(timeout);
      resolve(false);
    };
    document.head.appendChild(script);
  });
}

interface CryptoSessionData {
  orderNumber: string;
  txn_id: string;
  deposit_address: string;
  coin_amount: string;
  coin_symbol: string;
  network: string;
  expires_at: string;
  fiat_total: number;
  sandbox?: boolean;
}

const CRYPTO_SESSION_STORAGE_KEY = 'pending_crypto_session';
const PENDING_PAYSTACK_ORDER_KEY = 'pending_paystack_order';

function CheckoutContent() {
  const { cart, cartSubtotal, createOrder, finalizeLocalOrder } = useStore();
  const router = useRouter();
  const searchParams = useSearchParams();

  const paymentStatus = searchParams.get('payment_status');
  const paystackReferenceParam =
    searchParams.get('reference') || searchParams.get('trxref') || searchParams.get('session_id');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isVerifyingCard, setIsVerifyingCard] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [cancelMessage, setCancelMessage] = useState<string | null>(
    paymentStatus === 'cancelled'
      ? 'Payment was cancelled. You may retry or select another payment method below.'
      : null
  );

  const [formData, setFormData] = useState({
    email: '',
    firstName: '',
    lastName: '',
    phone: '',
    address: '',
    city: '',
    postcode: '',
  });

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('paystack_card');
  const [shippingType, setShippingType] = useState<ShippingMethodType>('standard');
  const [selectedCoin, setSelectedCoin] = useState<CryptoCoin>('usdt-trc20');

  // Native Inline Crypto Payment Terminal State
  const [cryptoSession, setCryptoSession] = useState<CryptoSessionData | null>(null);
  const [qrCodeUrl, setQrCodeUrl] = useState<string>('');
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [copiedAmount, setCopiedAmount] = useState(false);
  const [timeLeft, setTimeLeft] = useState<number>(20 * 60);
  const [isCheckingCryptoStatus, setIsCheckingCryptoStatus] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  const [promoInput, setPromoInput] = useState('');
  const [appliedPromo, setAppliedPromo] = useState('');
  const [promoError, setPromoError] = useState('');
  const [promoSuccess, setPromoSuccess] = useState('');

  const isChristmasEligible = cartSubtotal >= 200;
  const promoDiscountAmount =
    appliedPromo === 'COZY-CHRISTMAS' && isChristmasEligible
      ? Math.round(cartSubtotal * 0.1 * 100) / 100
      : 0;
  const cryptoDiscountAmount =
    paymentMethod === 'crypto' ? Math.round(cartSubtotal * 0.15 * 100) / 100 : 0;
  const discountAmount = Math.min(
    cartSubtotal,
    Number((promoDiscountAmount + cryptoDiscountAmount).toFixed(2))
  );

  const isFreeAll = cartSubtotal >= 130;

  const standardRate = isFreeAll ? 0 : 9.99;
  const expressRate = isFreeAll ? 0 : 14.99;
  const ultraFastRate = 59.99;
  const internationalRate = isFreeAll ? 0 : 19.99;

  const shippingCost =
    shippingType === 'express'
      ? expressRate
      : shippingType === 'ultrafast'
      ? ultraFastRate
      : shippingType === 'international'
      ? internationalRate
      : standardRate;

  const total = Math.max(0, cartSubtotal - discountAmount) + shippingCost;

  // Restore active crypto terminal session if customer refreshes /checkout
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const saved = sessionStorage.getItem(CRYPTO_SESSION_STORAGE_KEY);
        if (saved) {
          const parsed: CryptoSessionData = JSON.parse(saved);
          if (parsed?.txn_id && parsed?.expires_at) {
            const remaining = Math.floor((new Date(parsed.expires_at).getTime() - Date.now()) / 1000);
            if (remaining > 0) {
              setCryptoSession(parsed);
              setTimeLeft(remaining);
            } else {
              sessionStorage.removeItem(CRYPTO_SESSION_STORAGE_KEY);
            }
          }
        }
      } catch {
        // ignore storage errors
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const verifyAndCompletePaystackOrder = useCallback(
    async (reference: string, explicitOrderData?: any) => {
      setIsVerifyingCard(true);
      setCheckoutError(null);
      try {
        let orderData = explicitOrderData;
        if (!orderData) {
          const rawPending = sessionStorage.getItem(PENDING_PAYSTACK_ORDER_KEY);
          if (!rawPending) {
            throw new Error('Pending card order session not found. Please try again.');
          }
          orderData = JSON.parse(rawPending);
        }

        const res = await fetch('/api/payments/paystack/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reference, orderData }),
        });
        const data = await res.json();

        if (!res.ok || !data.verified) {
          throw new Error(data.error || data.message || 'Card payment verification failed');
        }

        const order = createOrder(
          {
            ...orderData,
            paymentMethod: 'Credit / Debit Card (Paystack)',
            paymentStatus: 'paid',
            orderFinalized: true,
            txnId: reference,
          },
          orderData.id
        );
        try {
          sessionStorage.removeItem(PENDING_PAYSTACK_ORDER_KEY);
        } catch {
          // ignore
        }

        router.push(`/order-confirmation?orderId=${order.id}`);
      } catch (err: any) {
        console.error('Paystack Verification Error:', err);
        setCancelMessage(err.message || 'Card payment verification failed.');
        setIsVerifyingCard(false);
        setIsSubmitting(false);
      }
    },
    [createOrder, router]
  );

  // Handle return from Paystack hosted callback redirect
  useEffect(() => {
    if (
      paystackReferenceParam &&
      (paymentStatus === 'success' || Boolean(searchParams.get('trxref')) || Boolean(searchParams.get('reference')))
    ) {
      const timer = setTimeout(() => {
        verifyAndCompletePaystackOrder(paystackReferenceParam);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [paymentStatus, paystackReferenceParam, searchParams, verifyAndCompletePaystackOrder]);

  // Live 20-minute countdown timer derived from expires_at
  useEffect(() => {
    if (!cryptoSession) return;
    const updateCountdown = () => {
      const remaining = Math.max(
        0,
        Math.floor((new Date(cryptoSession.expires_at).getTime() - Date.now()) / 1000)
      );
      setTimeLeft(remaining);
    };
    updateCountdown();
    const timer = setInterval(updateCountdown, 1000);
    return () => clearInterval(timer);
  }, [cryptoSession]);

  const completeConfirmedCryptoOrder = useCallback(
    (session: CryptoSessionData) => {
      try {
        sessionStorage.removeItem(CRYPTO_SESSION_STORAGE_KEY);
      } catch {
        // ignore
      }
      finalizeLocalOrder(session.orderNumber, session.txn_id);
      router.push(`/order-confirmation?orderId=${session.orderNumber}`);
    },
    [finalizeLocalOrder, router]
  );

  // Live on-chain payment polling (GET /api/orders/:orderNumber/status)
  useEffect(() => {
    if (!cryptoSession || !cryptoSession.txn_id || !cryptoSession.orderNumber) return;

    const pollStatus = async () => {
      try {
        const res = await fetch(
          `/api/orders/${encodeURIComponent(cryptoSession.orderNumber)}/status?txn_id=${encodeURIComponent(
            cryptoSession.txn_id
          )}`
        );
        if (!res.ok) return;
        const data = await res.json();
        if (data.paid === true || data.status === '1') {
          completeConfirmedCryptoOrder(cryptoSession);
        }
      } catch (err) {
        console.error('Crypto status poll error:', err);
      }
    };

    const interval = setInterval(pollStatus, 5000);
    return () => clearInterval(interval);
  }, [cryptoSession, completeConfirmedCryptoOrder]);

  // Generate local QR code using `qrcode`
  useEffect(() => {
    if (!cryptoSession?.deposit_address) return;
    const symbolLower = cryptoSession.coin_symbol.toLowerCase();
    const scheme =
      symbolLower === 'btc'
        ? `bitcoin:${cryptoSession.deposit_address}?amount=${cryptoSession.coin_amount}`
        : symbolLower === 'eth'
        ? `ethereum:${cryptoSession.deposit_address}`
        : cryptoSession.deposit_address;

    QRCode.toDataURL(scheme, {
      width: 220,
      margin: 2,
      color: { dark: '#2B2623', light: '#FFFFFF' },
    })
      .then((url) => setQrCodeUrl(url))
      .catch((err) => {
        console.error('QR generation failed:', err);
      });
  }, [cryptoSession]);

  const handleApplyPromo = (e: React.FormEvent) => {
    e.preventDefault();
    setPromoError('');
    setPromoSuccess('');
    const code = promoInput.trim().toUpperCase();
    if (code !== 'COZY-CHRISTMAS') {
      setPromoError('Invalid promo code. Use COZY-CHRISTMAS.');
      return;
    }
    if (!isChristmasEligible) {
      setPromoError('Order subtotal must be above £200 to apply COZY-CHRISTMAS (10% OFF).');
      return;
    }
    setAppliedPromo('COZY-CHRISTMAS');
    setPromoSuccess('Christmas discount of 10% applied successfully!');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    setCheckoutError(null);

    try {
      const orderId = `CCR-${Math.floor(100000 + Math.random() * 900000)}`;

      const shippingLabel =
        shippingType === 'express'
          ? `Express Shipping (£${expressRate.toFixed(2)})`
          : shippingType === 'ultrafast'
          ? `Ultra fast 1 day delivery (£${ultraFastRate.toFixed(2)})`
          : shippingType === 'international'
          ? `International shipping (£${internationalRate.toFixed(2)})`
          : `Standard Shipping (£${standardRate.toFixed(2)})`;

      const orderData = {
        id: orderId,
        email: formData.email,
        customerName: `${formData.firstName} ${formData.lastName}`,
        phone: formData.phone,
        shippingAddress: {
          address1: formData.address,
          city: formData.city,
          state: '',
          postalCode: formData.postcode,
          country: 'United Kingdom',
        },
        shippingMethod: shippingLabel,
        items: cart.map((item) => ({
          productId: item.productId,
          name: item.name,
          color: item.color,
          size: item.size,
          quantity: item.quantity,
          price: item.price,
          image: item.image,
        })),
        subtotal: cartSubtotal,
        discount: discountAmount,
        shippingCost: shippingCost,
        tax: 0,
        total: total,
      };

      if (paymentMethod === 'paystack_card') {
        const cardOrderData = {
          ...orderData,
          paymentMethod: 'Credit / Debit Card (Paystack)',
        };
        try {
          sessionStorage.setItem(PENDING_PAYSTACK_ORDER_KEY, JSON.stringify(cardOrderData));
        } catch {
          // ignore
        }

        const sessionRes = await fetch('/api/payments/paystack/initialize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: total,
            reference: orderId,
            customerInfo: {
              ...formData,
              country: 'United Kingdom',
            },
            shippingMethod: { label: shippingLabel },
            items: orderData.items,
            subtotal: cartSubtotal,
            discount: discountAmount,
            shippingCost,
          }),
        });

        const sessionData = await sessionRes.json();
        if (!sessionRes.ok || !sessionData.success || !sessionData.authorizationUrl) {
          throw new Error(
            sessionData.error || sessionData.message || 'Failed to initialize Paystack card checkout'
          );
        }

        const scriptReady = await loadPaystackInlineScript();
        if (scriptReady && typeof window.PaystackPop === 'function' && sessionData.accessCode) {
          try {
            const popup = new window.PaystackPop();
            popup.resumeTransaction(sessionData.accessCode, {
              onSuccess: (trx) => {
                verifyAndCompletePaystackOrder(trx?.reference || sessionData.reference, cardOrderData);
              },
              onCancel: () => {
                setCancelMessage('Card payment was cancelled. You can retry or select another payment method below.');
                setIsSubmitting(false);
              },
              onError: (err) => {
                setCheckoutError(err?.message || 'Card payment failed. Please try again.');
                setIsSubmitting(false);
              },
            });
            return;
          } catch (popupErr) {
            console.warn('Paystack Inline popup fallback to redirect:', popupErr);
          }
        }

        const parsedAuthUrl = new URL(sessionData.authorizationUrl);
        if (parsedAuthUrl.protocol !== 'https:') {
          throw new Error('Invalid Paystack authorization URL protocol.');
        }
        window.location.href = parsedAuthUrl.toString();
        return;
      }

      if (paymentMethod === 'crypto') {
        const cryptoRes = await fetch('/api/payments/payerurl/create-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: total,
            currency: 'GBP',
            reference: orderId,
            coinSlug: selectedCoin,
            customerEmail: formData.email,
            customerInfo: {
              ...formData,
              country: 'United Kingdom',
            },
            shippingMethod: { label: shippingLabel },
            items: orderData.items,
            subtotal: cartSubtotal,
            discount: discountAmount,
            shippingCost,
          }),
        });

        const cryptoData = await cryptoRes.json();
        if (!cryptoRes.ok || !cryptoData.success || !cryptoData.txn_id) {
          throw new Error(cryptoData.error || 'Failed to initialize PayerURL crypto payment session');
        }

        // Save pending order locally WITHOUT clearing cart and WITHOUT sending Zoho Mail
        createOrder(
          {
            ...orderData,
            paymentMethod: `Crypto (${cryptoData.coin_symbol || selectedCoin.toUpperCase()})`,
            paymentStatus: 'pending_payment',
            orderFinalized: false,
            txnId: cryptoData.txn_id,
          },
          orderId,
          { clearCartAfter: false }
        );

        const nextSession: CryptoSessionData = {
          orderNumber: orderId,
          txn_id: cryptoData.txn_id,
          deposit_address: cryptoData.deposit_address,
          coin_amount: String(cryptoData.coin_amount),
          coin_symbol: String(cryptoData.coin_symbol),
          network: String(cryptoData.network),
          expires_at: cryptoData.expires_at,
          fiat_total: total,
          sandbox: Boolean(cryptoData.sandbox),
        };

        try {
          sessionStorage.setItem(CRYPTO_SESSION_STORAGE_KEY, JSON.stringify(nextSession));
        } catch {
          // ignore
        }

        setCryptoSession(nextSession);
        setStatusFeedback(null);
        setIsSubmitting(false);
        return;
      }

      // Bank Transfer order (standard immediate confirmation)
      const order = createOrder(
        {
          ...orderData,
          paymentMethod: 'Bank Transfer',
          paymentStatus: 'pending_payment',
          orderFinalized: true,
        },
        orderId
      );

      await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: order.id,
          customerInfo: {
            ...formData,
            country: 'United Kingdom',
          },
          shippingMethod: { label: order.shippingMethod },
          paymentMethod: { type: 'bank_transfer', label: 'Bank Transfer' },
          cart: order.items,
          cartSubtotal: order.subtotal,
          discount: order.discount,
          shippingCost: order.shippingCost,
          orderTotal: order.total,
        }),
      });

      router.push(`/order-confirmation?orderId=${order.id}`);
    } catch (err: any) {
      console.error('Order Submission Error:', err);
      setCheckoutError(
        err.message || 'There was an issue processing your order. Please try again or contact support.'
      );
      setIsSubmitting(false);
    }
  };

  const handleManualStatusCheck = async () => {
    if (!cryptoSession || isCheckingCryptoStatus) return;
    setIsCheckingCryptoStatus(true);
    setStatusFeedback(null);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(cryptoSession.orderNumber)}/status?txn_id=${encodeURIComponent(
          cryptoSession.txn_id
        )}`
      );
      const data = await res.json();
      if (res.ok && (data.paid === true || data.status === '1')) {
        completeConfirmedCryptoOrder(cryptoSession);
      } else {
        setStatusFeedback(
          'Payment not detected on-chain yet. Once your transfer broadcasts, confirmation happens automatically.'
        );
      }
    } catch (err: any) {
      setStatusFeedback(err.message || 'Could not verify on-chain status right now.');
    } finally {
      setIsCheckingCryptoStatus(false);
    }
  };

  const handleSandboxSimulateConfirm = async () => {
    if (!cryptoSession || !cryptoSession.sandbox || isCheckingCryptoStatus) return;
    setIsCheckingCryptoStatus(true);
    setStatusFeedback(null);
    try {
      const res = await fetch('/api/payments/payerurl/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          txn_id: cryptoSession.txn_id,
          order_id: cryptoSession.orderNumber,
          status: '1',
          paid: true,
          sandbox_simulate: true,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.orderFinalized) {
        throw new Error(data.error || 'Sandbox confirmation failed');
      }
      completeConfirmedCryptoOrder(cryptoSession);
    } catch (err: any) {
      setStatusFeedback(err.message || 'Sandbox confirmation failed.');
    } finally {
      setIsCheckingCryptoStatus(false);
    }
  };

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  if (isVerifyingCard) {
    return (
      <div className="max-w-md mx-auto py-28 text-center space-y-6">
        <Loader2 className="w-16 h-16 animate-spin text-[#8C6A54] mx-auto" />
        <div className="space-y-2">
          <h2 className="text-2xl font-serif font-bold text-[#2B2623]">Verifying Card Payment...</h2>
          <p className="text-sm text-[#736B63]">
            Please wait while we confirm your card payment securely with Paystack.
          </p>
        </div>
      </div>
    );
  }

  // Native Inline Crypto Payment Terminal View (Zero External Redirects)
  if (cryptoSession) {
    const isExpired = timeLeft <= 0;

    return (
      <div className="max-w-2xl mx-auto bg-white p-6 sm:p-8 rounded-sm border border-[#EAE3D9] shadow-md space-y-6">
        <div className="text-center space-y-2 pb-4 border-b border-[#EAE3D9]">
          <div className="inline-flex items-center justify-center w-12 h-12 bg-[#FAF5EE] text-[#8C6A54] rounded-full mb-1">
            <Coins className="w-6 h-6" />
          </div>
          <div className="flex items-center justify-center gap-2">
            <span className="text-[10px] font-bold uppercase tracking-widest bg-[#FAF5EE] text-[#8C6A54] border border-[#EAE3D9] px-2.5 py-0.5 rounded-sm">
              Order #{cryptoSession.orderNumber}
            </span>
            <span className="text-[10px] font-bold uppercase tracking-widest bg-amber-50 text-amber-800 border border-amber-200 px-2.5 py-0.5 rounded-sm">
              Awaiting Payment
            </span>
          </div>
          <h2 className="text-xl font-serif font-bold text-[#2B2623]">
            Cryptocurrency Deposit Terminal
          </h2>
          <p className="text-xs text-[#736B63]">
            Send the exact {cryptoSession.coin_symbol} amount below on the{' '}
            <strong>{cryptoSession.network}</strong> network. Your order and Zoho confirmation email
            will trigger automatically once confirmed on-chain.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center bg-[#FAF8F5] p-6 rounded-sm border border-[#EAE3D9]">
          <div className="flex flex-col items-center justify-center space-y-3">
            <div className="bg-white p-3 border border-[#EAE3D9] rounded-sm shadow-xs relative w-[220px] h-[220px]">
              {qrCodeUrl ? (
                <Image
                  src={qrCodeUrl}
                  alt="Deposit QR Code"
                  fill
                  sizes="220px"
                  className="rounded-xs object-contain p-2"
                  unoptimized
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-[#FAF5EE] text-[#736B63]">
                  <Loader2 className="w-8 h-8 animate-spin" />
                </div>
              )}
            </div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#736B63]">
              Scan with {cryptoSession.coin_symbol} Wallet
            </span>
          </div>

          <div className="space-y-4 text-left">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#736B63]">
                Exact Amount Due
              </p>
              <div className="flex items-center justify-between gap-2 mt-1 bg-white p-2.5 border border-[#D9D0C3] rounded-sm">
                <div className="flex items-baseline gap-2 min-w-0">
                  <span className="text-xl font-bold font-mono text-[#2B2623] truncate">
                    {cryptoSession.coin_amount}
                  </span>
                  <span className="text-xs font-bold text-[#8C6A54]">
                    {cryptoSession.coin_symbol}
                  </span>
                  <span className="text-[10px] bg-[#EAE3D9] text-[#2B2623] px-2 py-0.5 rounded-sm font-bold">
                    {cryptoSession.network}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(cryptoSession.coin_amount);
                    setCopiedAmount(true);
                    setTimeout(() => setCopiedAmount(false), 2500);
                  }}
                  className="bg-[#FAF5EE] hover:bg-[#EAE3D9] text-[#2B2623] p-1.5 rounded-xs transition-colors shrink-0 cursor-pointer"
                  title="Copy Amount"
                >
                  {copiedAmount ? (
                    <Check className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
              </div>
              <p className="text-[11px] text-[#736B63] mt-1">
                Order Total: <strong>{formatPrice(cryptoSession.fiat_total)}</strong>
              </p>
            </div>

            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#736B63]">
                Deposit Wallet Address
              </p>
              <div className="flex items-center gap-2 mt-1 bg-white p-2.5 border border-[#D9D0C3] rounded-sm">
                <span className="text-xs font-mono text-[#2B2623] truncate select-all">
                  {cryptoSession.deposit_address}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(cryptoSession.deposit_address);
                    setCopiedAddress(true);
                    setTimeout(() => setCopiedAddress(false), 2500);
                  }}
                  className="bg-[#FAF5EE] hover:bg-[#EAE3D9] text-[#2B2623] p-1.5 rounded-xs transition-colors shrink-0 cursor-pointer"
                  title="Copy Address"
                >
                  {copiedAddress ? (
                    <Check className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
              </div>
              {copiedAddress && (
                <p className="text-[10px] text-emerald-600 font-medium mt-1">
                  Deposit address copied!
                </p>
              )}
            </div>

            <div
              className={`border p-3 rounded-sm text-[11px] space-y-1 ${
                isExpired
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              <p className="font-bold flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                <span>
                  {isExpired
                    ? 'Payment Window Expired'
                    : `Time Remaining: ${formatTimer(timeLeft)}`}
                </span>
              </p>
              <p>
                {isExpired
                  ? 'Please generate a new deposit address to ensure an accurate exchange rate.'
                  : 'Checking blockchain automatically every 5 seconds. Your bag stays saved until confirmed.'}
              </p>
            </div>
          </div>
        </div>

        {statusFeedback && (
          <div className="bg-[#FAF5EE] border border-[#EAE3D9] text-[#5C554F] p-3 rounded-sm text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-[#8C6A54] shrink-0" />
            <span>{statusFeedback}</span>
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-[#EAE3D9]">
          <button
            type="button"
            onClick={() => {
              sessionStorage.removeItem(CRYPTO_SESSION_STORAGE_KEY);
              setCryptoSession(null);
              setStatusFeedback(null);
            }}
            className="text-xs font-bold text-[#736B63] hover:text-[#2B2623] underline cursor-pointer"
          >
            &larr; Change Payment Method
          </button>

          <div className="flex flex-col sm:flex-row gap-2.5 w-full sm:w-auto">
            {cryptoSession.sandbox && (
              <button
                type="button"
                onClick={handleSandboxSimulateConfirm}
                disabled={isCheckingCryptoStatus}
                className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold uppercase tracking-wider py-3 px-4 rounded-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Simulate Sandbox Confirmation</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleManualStatusCheck}
              disabled={isCheckingCryptoStatus || isExpired}
              className="bg-[#2B2623] hover:bg-[#47403C] text-white text-xs font-bold uppercase tracking-widest py-3 px-6 rounded-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isCheckingCryptoStatus ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Checking On-Chain...</span>
                </>
              ) : (
                <>
                  <RefreshCw className="w-4 h-4" />
                  <span>Check Payment Status</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (cart.length === 0) {
    return (
      <div className="text-center py-20 bg-white border border-[#EAE3D9] rounded-sm">
        <ShoppingBag className="w-12 h-12 text-[#D9D0C3] mx-auto mb-4" />
        <p className="text-sm text-[#736B63]">Your bag is empty.</p>
        <button
          onClick={() => router.push('/shop')}
          className="mt-4 text-xs font-bold uppercase tracking-widest text-[#8C6A54] hover:underline cursor-pointer"
        >
          Browse Shop
        </button>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-12">
      <form onSubmit={handleSubmit} className="space-y-8">
        {checkoutError && (
          <div className="bg-red-50 border border-red-200 text-red-700 p-4 rounded-sm text-xs flex items-start gap-3">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Payment Initialization Error</p>
              <p className="mt-0.5">{checkoutError}</p>
            </div>
          </div>
        )}

        {cancelMessage && (
          <div className="bg-amber-50 border border-amber-200 text-amber-800 p-4 rounded-sm text-xs flex items-start gap-3">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Payment Notice</p>
              <p className="mt-0.5">{cancelMessage}</p>
            </div>
          </div>
        )}

        <section className="bg-white p-6 rounded-sm border border-[#EAE3D9] shadow-sm">
          <h2 className="text-sm font-serif font-bold text-[#2B2623] mb-6 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#8C6A54]" />
            Shipping Details
          </h2>
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-[10px] font-bold uppercase tracking-widest text-[#736B63] mb-1">
                First Name
              </label>
              <input
                type="text"
                required
                className="w-full bg-[#FAF8F5] border border-[#D9D0C3] rounded-sm p-3 text-sm focus:outline-none focus:border-[#8C6A54]"
                value={formData.firstName}
                onChange={(e) => setFormData({ ...formData, firstName: e.target.value })}
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-[10px] font-bold uppercase tracking-widest text-[#736B63] mb-1">
                Last Name
              </label>
              <input
                type="text"
                required
                className="w-full bg-[#FAF8F5] border border-[#D9D0C3] rounded-sm p-3 text-sm focus:outline-none focus:border-[#8C6A54]"
                value={formData.lastName}
                onChange={(e) => setFormData({ ...formData, lastName: e.target.value })}
              />
            </div>
            <div className="col-span-2">
              <label className="block text-[10px] font-bold uppercase tracking-widest text-[#736B63] mb-1">
                Email Address
              </label>
              <input
                type="email"
                required
                className="w-full bg-[#FAF8F5] border border-[#D9D0C3] rounded-sm p-3 text-sm focus:outline-none focus:border-[#8C6A54]"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              />
            </div>
            <div className="col-span-2">
              <label className="block text-[10px] font-bold uppercase tracking-widest text-[#736B63] mb-1">
                Phone Number
              </label>
              <input
                type="tel"
                required
                className="w-full bg-[#FAF8F5] border border-[#D9D0C3] rounded-sm p-3 text-sm focus:outline-none focus:border-[#8C6A54]"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
              />
            </div>
            <div className="col-span-2">
              <label className="block text-[10px] font-bold uppercase tracking-widest text-[#736B63] mb-1">
                Address
              </label>
              <input
                type="text"
                required
                className="w-full bg-[#FAF8F5] border border-[#D9D0C3] rounded-sm p-3 text-sm focus:outline-none focus:border-[#8C6A54]"
                value={formData.address}
                onChange={(e) => setFormData({ ...formData, address: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-[#736B63] mb-1">
                City
              </label>
              <input
                type="text"
                required
                className="w-full bg-[#FAF8F5] border border-[#D9D0C3] rounded-sm p-3 text-sm focus:outline-none focus:border-[#8C6A54]"
                value={formData.city}
                onChange={(e) => setFormData({ ...formData, city: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-[#736B63] mb-1">
                Postcode
              </label>
              <input
                type="text"
                required
                className="w-full bg-[#FAF8F5] border border-[#D9D0C3] rounded-sm p-3 text-sm focus:outline-none focus:border-[#8C6A54]"
                value={formData.postcode}
                onChange={(e) => setFormData({ ...formData, postcode: e.target.value })}
              />
            </div>
          </div>
        </section>

        {/* Shipping Method Section */}
        <section className="bg-white p-6 rounded-sm border border-[#EAE3D9] shadow-sm">
          <h2 className="text-sm font-serif font-bold text-[#2B2623] mb-4 flex items-center gap-2">
            <Truck className="w-4 h-4 text-[#8C6A54]" />
            Shipping Method
          </h2>
          <div className="space-y-3">
            <label
              className={`flex items-center justify-between p-4 border rounded-sm cursor-pointer transition-all ${
                shippingType === 'standard'
                  ? 'bg-[#FAF8F5] border-[#8C6A54]'
                  : 'bg-white border-[#EAE3D9] hover:border-[#D9D0C3]'
              }`}
            >
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  className="accent-[#2B2623]"
                  name="shippingMethod"
                  checked={shippingType === 'standard'}
                  onChange={() => setShippingType('standard')}
                />
                <div>
                  <p className="text-xs font-bold text-[#2B2623]">Standard Shipping</p>
                  <p className="text-[10px] text-[#736B63]">
                    3 to 5 business days via Royal Mail (Free over £130)
                  </p>
                </div>
              </div>
              <span className="text-xs font-bold text-[#2B2623]">
                {standardRate === 0 ? 'FREE' : formatPrice(standardRate)}
              </span>
            </label>

            <label
              className={`flex items-center justify-between p-4 border rounded-sm cursor-pointer transition-all ${
                shippingType === 'express'
                  ? 'bg-[#FAF8F5] border-[#8C6A54]'
                  : 'bg-white border-[#EAE3D9] hover:border-[#D9D0C3]'
              }`}
            >
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  className="accent-[#2B2623]"
                  name="shippingMethod"
                  checked={shippingType === 'express'}
                  onChange={() => setShippingType('express')}
                />
                <div>
                  <p className="text-xs font-bold text-[#2B2623]">Express Shipping</p>
                  <p className="text-[10px] text-[#736B63]">1 to 2 business days</p>
                </div>
              </div>
              <span className="text-xs font-bold text-[#2B2623]">
                {expressRate === 0 ? 'FREE' : formatPrice(expressRate)}
              </span>
            </label>

            <label
              className={`flex items-center justify-between p-4 border rounded-sm cursor-pointer transition-all ${
                shippingType === 'ultrafast'
                  ? 'bg-[#FAF8F5] border-[#8C6A54]'
                  : 'bg-white border-[#EAE3D9] hover:border-[#D9D0C3]'
              }`}
            >
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  className="accent-[#2B2623]"
                  name="shippingMethod"
                  checked={shippingType === 'ultrafast'}
                  onChange={() => setShippingType('ultrafast')}
                />
                <div>
                  <p className="text-xs font-bold text-[#2B2623]">Ultra fast 1 day delivery</p>
                  <p className="text-[10px] text-[#736B63]">Guaranteed next business day delivery</p>
                </div>
              </div>
              <span className="text-xs font-bold text-[#2B2623]">{formatPrice(ultraFastRate)}</span>
            </label>

            <label
              className={`flex items-center justify-between p-4 border rounded-sm cursor-pointer transition-all ${
                shippingType === 'international'
                  ? 'bg-[#FAF8F5] border-[#8C6A54]'
                  : 'bg-white border-[#EAE3D9] hover:border-[#D9D0C3]'
              }`}
            >
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  className="accent-[#2B2623]"
                  name="shippingMethod"
                  checked={shippingType === 'international'}
                  onChange={() => setShippingType('international')}
                />
                <div>
                  <p className="text-xs font-bold text-[#2B2623]">International shipping</p>
                  <p className="text-[10px] text-[#736B63]">5-7 Days delivery worldwide</p>
                </div>
              </div>
              <span className="text-xs font-bold text-[#2B2623]">
                {internationalRate === 0 ? 'FREE' : formatPrice(internationalRate)}
              </span>
            </label>
          </div>
        </section>

        <section className="bg-white p-6 rounded-sm border border-[#EAE3D9] shadow-sm">
          <h2 className="text-sm font-serif font-bold text-[#2B2623] mb-4 flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-[#8C6A54]" />
            Payment Method
          </h2>

          <div className="bg-[#EBF7EE] p-4 rounded-sm border border-[#CDE9D2] space-y-2.5 mb-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-[#1E7E34] uppercase tracking-wider">
                <MessageCircle className="w-4 h-4 fill-[#1E7E34] text-[#1E7E34]" />
                <span>WhatsApp Live Support &amp; Order Placement</span>
              </div>
              <span className="text-[10px] font-bold bg-[#25D366] text-white px-2 py-0.5 rounded-full">
                Online
              </span>
            </div>
            <p className="text-[11px] text-[#2B5435] leading-relaxed">
              Prefer to place your order directly via WhatsApp or need help? Chat with our team at{' '}
              <strong>{WHATSAPP_PHONE_DISPLAY}</strong> to complete your order and confirm payment
              details.
            </p>
            <a
              id="checkout-whatsapp-btn"
              href={getWhatsAppCartOrderUrl(cart, total)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 w-full bg-[#25D366] hover:bg-[#20ba59] text-white text-xs font-bold uppercase tracking-wider py-3 px-4 rounded-xs transition-colors cursor-pointer shadow-xs"
            >
              <MessageCircle className="w-4 h-4 fill-white" />
              <span>Place Order via WhatsApp ({WHATSAPP_PHONE_DISPLAY})</span>
            </a>
          </div>

          <div className="space-y-4 mb-6">
            <label
              className={`flex items-center justify-between p-4 border rounded-sm cursor-pointer transition-all ${
                paymentMethod === 'paystack_card'
                  ? 'bg-[#FAF8F5] border-[#8C6A54]'
                  : 'bg-white border-[#EAE3D9] hover:border-[#D9D0C3]'
              }`}
            >
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  className="accent-[#2B2623]"
                  name="paymentMethod"
                  checked={paymentMethod === 'paystack_card'}
                  onChange={() => setPaymentMethod('paystack_card')}
                />
                <div>
                  <p className="text-xs font-bold text-[#2B2623]">
                    Credit / Debit Card (Visa, Mastercard)
                  </p>
                  <p className="text-[10px] text-[#736B63]">
                    Securely processed via Paystack
                  </p>
                </div>
              </div>
              <CreditCard className="w-4 h-4 text-[#8C6A54]" />
            </label>

            <label
              className={`flex items-center justify-between p-4 border rounded-sm cursor-pointer transition-all ${
                paymentMethod === 'bank_transfer'
                  ? 'bg-[#FAF8F5] border-[#8C6A54]'
                  : 'bg-white border-[#EAE3D9] hover:border-[#D9D0C3]'
              }`}
            >
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  className="accent-[#2B2623]"
                  name="paymentMethod"
                  checked={paymentMethod === 'bank_transfer'}
                  onChange={() => setPaymentMethod('bank_transfer')}
                />
                <div>
                  <p className="text-xs font-bold text-[#2B2623]">Bank Transfer</p>
                  <p className="text-[10px] text-[#736B63]">
                    Instructions sent after order placement
                  </p>
                </div>
              </div>
              <Landmark className="w-4 h-4 text-[#8C6A54]" />
            </label>

            <label
              className={`flex items-center justify-between p-4 border rounded-sm cursor-pointer transition-all ${
                paymentMethod === 'crypto'
                  ? 'bg-[#FAF8F5] border-[#8C6A54]'
                  : 'bg-white border-[#EAE3D9] hover:border-[#D9D0C3]'
              }`}
            >
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  className="accent-[#2B2623]"
                  name="paymentMethod"
                  checked={paymentMethod === 'crypto'}
                  onChange={() => setPaymentMethod('crypto')}
                />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs font-bold text-[#2B2623]">
                      Cryptocurrency (BTC, USDT, ETH, USDC)
                    </p>
                    <span className="text-[9px] font-extrabold uppercase tracking-wider bg-gradient-to-r from-[#B91C1C] to-[#166534] text-[#FEF3C7] px-2 py-0.5 rounded-sm border border-[#FBBF24]/60">
                      🎄 15% OFF Christmas Special
                    </span>
                  </div>
                  <p className="text-[10px] text-[#3C6E47] font-semibold mt-0.5">
                    Save {formatPrice(Math.round(cartSubtotal * 0.15 * 100) / 100)} (15% OFF)
                    automatically • On-chain terminal inside checkout
                  </p>
                </div>
              </div>
              <Coins className="w-4 h-4 text-[#8C6A54]" />
            </label>
          </div>

          {paymentMethod === 'crypto' && (
            <div className="bg-[#FAF5EE] p-4 rounded-sm border border-[#EAE3D9] mb-6 space-y-3">
              <label className="block text-[10px] font-bold uppercase tracking-wider text-[#736B63]">
                Select Cryptocurrency Network
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { id: 'usdt-trc20', name: 'USDT (TRC20)' },
                  { id: 'btc', name: 'Bitcoin (BTC)' },
                  { id: 'eth', name: 'Ethereum (ETH)' },
                  { id: 'usdc', name: 'USDC (ERC20)' },
                ].map((coin) => (
                  <button
                    key={coin.id}
                    type="button"
                    onClick={() => setSelectedCoin(coin.id as CryptoCoin)}
                    className={`p-2.5 text-xs font-bold rounded-sm border transition-all cursor-pointer text-center ${
                      selectedCoin === coin.id
                        ? 'bg-[#2B2623] text-white border-[#2B2623]'
                        : 'bg-white text-[#2B2623] border-[#D9D0C3] hover:border-[#8C6A54]'
                    }`}
                  >
                    {coin.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="bg-[#FAF5EE] p-4 rounded-sm border border-[#EAE3D9] mb-6">
            <p className="text-[11px] text-[#5C554F] leading-relaxed">
              <strong>Note:</strong> Card payments are processed securely via Paystack. Crypto orders
              display an instant on-chain wallet &amp; QR terminal right here and finalize only after
              blockchain confirmation.
            </p>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full bg-[#2B2623] text-white text-xs font-bold uppercase tracking-widest py-4 rounded-sm hover:bg-[#47403C] disabled:opacity-50 transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Processing...
              </>
            ) : (
              <>
                <Lock className="w-3.5 h-3.5" />
                {paymentMethod === 'paystack_card'
                  ? 'Proceed to Secure Card Payment • '
                  : 'Place Order • '}
                {formatPrice(total)}
              </>
            )}
          </button>
        </section>
      </form>

      <div className="space-y-6">
        <div className="bg-[#FAF8F5] p-6 rounded-sm border border-[#EAE3D9]">
          <h3 className="text-xs font-bold uppercase tracking-widest text-[#2B2623] mb-4">
            Order Summary
          </h3>
          <div className="space-y-4 max-h-[300px] overflow-y-auto mb-4">
            {cart.map((item) => (
              <div key={item.id} className="flex gap-3">
                <div className="w-12 h-14 relative bg-white border border-[#EAE3D9] rounded-xs overflow-hidden shrink-0">
                  <Image
                    src={item.image}
                    alt={item.name}
                    fill
                    sizes="48px"
                    className="object-cover"
                    referrerPolicy="no-referrer"
                  />
                </div>
                <div className="flex-1">
                  <p className="text-xs font-bold text-[#2B2623]">{item.name}</p>
                  <p className="text-[10px] text-[#736B63]">
                    {item.color} • {item.size} • x{item.quantity}
                  </p>
                </div>
                <p className="text-xs font-semibold text-[#2B2623]">
                  {formatPrice(item.price * item.quantity)}
                </p>
              </div>
            ))}
          </div>

          {/* Promo Code Box */}
          <div className="pt-4 border-t border-[#EAE3D9] mt-4 space-y-2">
            <label className="block text-[10px] font-bold uppercase tracking-wider text-[#736B63] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#B86246]" />
              <span>Christmas Promo Code</span>
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="COZY-CHRISTMAS"
                value={promoInput}
                onChange={(e) => setPromoInput(e.target.value)}
                className="flex-1 bg-white border border-[#D9D0C3] rounded-sm p-2 text-xs uppercase focus:outline-none focus:border-[#8C6A54]"
              />
              <button
                type="button"
                onClick={handleApplyPromo}
                className="bg-[#2B2623] text-white text-xs font-bold px-4 py-2 rounded-sm hover:bg-[#47403C] transition-colors cursor-pointer"
              >
                Apply
              </button>
            </div>
            {promoError && <p className="text-[11px] text-red-600 font-medium">{promoError}</p>}
            {promoSuccess && (
              <p className="text-[11px] text-emerald-600 font-medium">{promoSuccess}</p>
            )}
            {!appliedPromo && (
              <p className="text-[10px] text-[#736B63] leading-relaxed">
                🎄 <strong>10% OFF</strong> on orders over £200 with code{' '}
                <code className="bg-[#F0EBE1] px-1 py-0.5 rounded text-[#2B2623] font-bold">
                  COZY-CHRISTMAS
                </code>
                .
              </p>
            )}
          </div>

          <div className="space-y-3 pt-4 border-t border-[#EAE3D9] mt-4">
            <div className="flex justify-between text-xs text-[#5C554F]">
              <span>Subtotal</span>
              <span>{formatPrice(cartSubtotal)}</span>
            </div>
            {promoDiscountAmount > 0 && (
              <div className="flex justify-between text-xs text-[#B86246] font-semibold">
                <span>Christmas Promo (COZY-CHRISTMAS 10%)</span>
                <span>-{formatPrice(promoDiscountAmount)}</span>
              </div>
            )}
            {cryptoDiscountAmount > 0 && (
              <div className="flex justify-between text-xs text-[#166534] font-bold">
                <span>🎄 Christmas Crypto Discount (15% OFF)</span>
                <span>-{formatPrice(cryptoDiscountAmount)}</span>
              </div>
            )}
            <div className="flex justify-between text-xs text-[#5C554F]">
              <span>
                Shipping (
                {shippingType === 'express'
                  ? 'Express'
                  : shippingType === 'ultrafast'
                  ? 'Ultra Fast 1-Day'
                  : shippingType === 'international'
                  ? 'International'
                  : 'Standard'}
                )
              </span>
              <span>{shippingCost === 0 ? 'FREE' : formatPrice(shippingCost)}</span>
            </div>
            <div className="flex justify-between text-sm font-bold text-[#2B2623] pt-3 border-t border-[#EAE3D9]">
              <span>Total</span>
              <span>{formatPrice(total)}</span>
            </div>
          </div>
        </div>
        <div className="flex items-center justify-center gap-2 text-[10px] font-bold text-[#3C6E47] uppercase tracking-wider">
          <ShieldCheck className="w-4 h-4" />
          <span>Secure Checkout Protocol</span>
        </div>
      </div>
    </div>
  );
}

export default function CheckoutForm() {
  return (
    <Suspense
      fallback={
        <div className="py-24 text-center">
          <Loader2 className="w-8 h-8 animate-spin mx-auto text-[#8C6A54]" />
        </div>
      }
    >
      <CheckoutContent />
    </Suspense>
  );
}
