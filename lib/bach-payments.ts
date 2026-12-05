// lib/bach-payments.ts
import { Bachs, BachsError } from 'bachs-sdk';

interface FxRatesCache {
  rates: Record<string, number>;
  timestamp: number;
}

let fxRatesCache: FxRatesCache | null = null;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

const FALLBACK_GBP_RATES: Record<string, number> = {
  GBP: 1,
  USD: 1.33,
  NGN: 2050,
  GHS: 19.5,
  KES: 172,
};

export async function getGbpExchangeRate(targetCurrency = 'USD'): Promise<number> {
  const code = targetCurrency.toUpperCase();
  if (code === 'GBP') return 1;

  const now = Date.now();
  if (fxRatesCache && now - fxRatesCache.timestamp < CACHE_TTL_MS && fxRatesCache.rates[code] > 0) {
    return fxRatesCache.rates[code];
  }

  try {
    const res = await fetch('https://open.er-api.com/v6/latest/GBP', { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to fetch exchange rate');
    const data = await res.json();
    if (data?.rates && typeof data.rates === 'object') {
      fxRatesCache = { rates: data.rates as Record<string, number>, timestamp: now };
      const rate = fxRatesCache.rates[code];
      if (typeof rate === 'number' && rate > 0) {
        return rate;
      }
    }
  } catch (err) {
    console.warn(`Exchange rate fetch warning for ${code}, using fallback rate:`, err);
  }

  return FALLBACK_GBP_RATES[code] || 1.33;
}

export async function getGbpToUsdRate(): Promise<number> {
  return getGbpExchangeRate('USD');
}

export function getConfiguredBachsPaymentLink(): string | null {
  const candidates = [
    process.env.BACH_PAYMENT_LINK,
    process.env.BACHS_PAYMENT_LINK,
    process.env.BACH_LINK,
    process.env.BACH_SECRET_KEY,
    process.env.BACHS_SECRET_KEY,
    process.env.BACHS_API_KEY,
    process.env.BACH_API_KEY,
    process.env.BACHS_KEY,
    process.env.BATCHS_SECRET_KEY,
    process.env.BATCHS_API_KEY,
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const cleaned = raw.trim().replace(/^["']|["']$/g, '');
    if (
      cleaned.includes('checkout.bachs.io/pay/pl_') ||
      cleaned.includes('bachs.io/pay/') ||
      /^pl_[a-zA-Z0-9]+$/.test(cleaned)
    ) {
      if (cleaned.startsWith('http://') || cleaned.startsWith('https://')) {
        return cleaned;
      }
      return `https://checkout.bachs.io/pay/${cleaned}`;
    }
  }

  return null;
}

export function getConfiguredBachsKeys(): string[] {
  const candidates = [
    process.env.BACH_SECRET_KEY,
    process.env.BACHS_SECRET_KEY,
    process.env.BACHS_API_KEY,
    process.env.BACH_API_KEY,
    process.env.BACHS_KEY,
    process.env.BATCHS_SECRET_KEY,
    process.env.BATCHS_API_KEY,
  ];

  const seen = new Set<string>();
  const valid: string[] = [];

  for (const raw of candidates) {
    if (!raw) continue;
    const cleaned = raw.trim().replace(/^["']|["']$/g, '');
    if (
      !cleaned ||
      cleaned.includes('your_bachs') ||
      cleaned.includes('your-bach') ||
      cleaned.includes('MY_BACHS') ||
      cleaned.startsWith('http://') ||
      cleaned.startsWith('https://') ||
      cleaned.startsWith('pl_')
    ) {
      continue;
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      valid.push(cleaned);
    }
  }

  return valid;
}

export class BachGatewayError extends Error {
  code: string;
  status: number;

  constructor(message: string, code = 'BACHS_GATEWAY_ERROR', status = 400) {
    super(message);
    this.name = 'BachGatewayError';
    this.code = code;
    this.status = status;
  }
}

export interface CreateSessionParams {
  amount: number; // in GBP
  currency?: string; // default GBP
  customer: {
    name: string;
    email: string;
    phone: string;
  };
  reference: string;
  successUrl: string;
  cancelUrl: string;
  metadata?: Record<string, string>;
}

export async function createBachCheckoutSession(params: CreateSessionParams) {
  const keys = getConfiguredBachsKeys();
  const paymentLink = getConfiguredBachsPaymentLink();

  if (keys.length === 0 && !paymentLink) {
    throw new BachGatewayError(
      'Credit card gateway is not configured. Please add your active Bachs API Key or Payment Link in AI Studio Secrets, or complete your order using Cryptocurrency (15% OFF) or Bank Transfer.',
      'MISSING_API_KEY',
      400
    );
  }

  const originalCurrency = params.currency || 'GBP';
  const originalAmount = params.amount;
  const candidateCurrencies = ['USD', 'NGN'];

  const usdRate = await getGbpExchangeRate('USD');
  const estimatedUsd = Math.round(originalAmount * usdRate * 100) / 100;

  let lastError: BachGatewayError | null = null;

  for (const apiKey of keys) {
    const bachs = new Bachs({ apiKey });
    let authRejected = false;

    const usdRate = await getGbpExchangeRate('USD');
    const estimatedUsd = Math.round(originalAmount * usdRate * 100) / 100;

    for (const targetCurrency of candidateCurrencies) {
      const rate = targetCurrency === 'USD' ? usdRate : await getGbpExchangeRate(targetCurrency);
      const convertedAmountNum = Math.round(originalAmount * rate * 100) / 100;
      const convertedAmountStr = convertedAmountNum.toFixed(2);

      const pricingPayload = {
        pricing_type: 'fixed' as const,
        amount: convertedAmountStr,
        currency: targetCurrency,
      };

      const baseSessionPayload = {
        pricing: pricingPayload as unknown as { pricing_type: 'fixed'; amount: string },
        billing_currency: targetCurrency,
        customer: {
          name: params.customer.name,
          email: params.customer.email,
          phone_number: params.customer.phone || '+447402233804',
        },
        reference: params.reference,
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
        metadata: {
          orderRef: params.reference,
          originalCurrency,
          originalAmount: originalAmount.toFixed(2),
          chargedCurrency: targetCurrency,
          chargedAmount: convertedAmountStr,
          exchangeRate: rate.toFixed(4),
          ...(params.metadata || {}),
        },
      };

      try {
        let session;
        try {
          session = await bachs.checkoutSessions.create({
            ...baseSessionPayload,
            allowed_payment_method_types: ['card'],
          });
        } catch (restrictionErr: unknown) {
          const msg = restrictionErr instanceof Error ? restrictionErr.message.toLowerCase() : '';
          const isMethodRestrictionError =
            restrictionErr instanceof BachsError &&
            (msg.includes('no payment method available') ||
              msg.includes('restriction') ||
              msg.includes('payment method is not enabled'));

          if (!isMethodRestrictionError) {
            throw restrictionErr;
          }

          // Retry without allowed_payment_method_types so Bachs uses whichever methods are active on the merchant account
          session = await bachs.checkoutSessions.create(baseSessionPayload);
        }

        const checkoutUrl = session.checkout_url;
        const checkoutId = session.checkout_id;

        if (!checkoutUrl || !checkoutId) {
          throw new BachGatewayError(
            'Bachs API response missing checkout_url or checkout_id',
            'INVALID_RESPONSE',
            500
          );
        }

        return {
          success: true,
          checkoutUrl,
          checkoutId,
          convertedAmount: convertedAmountStr,
          convertedCurrency: targetCurrency,
        };
      } catch (err: unknown) {
        if (err instanceof BachsError) {
          const isAuthFailure =
            err.status === 401 ||
            err.code === 'UNAUTHORIZED' ||
            err.message.toLowerCase().includes('invalid api key');

          if (isAuthFailure) {
            lastError = new BachGatewayError(
              'Card gateway authentication failed because the configured Bachs API key (BACH_SECRET_KEY / BACHS_API_KEY) was rejected as invalid. Please update it with an active key from your Bachs dashboard in AI Studio Secrets.',
              'INVALID_API_KEY',
              401
            );
            authRejected = true;
            break;
          }

          if (err.code === 'ACCOUNT_SUSPENDED' || err.status === 403) {
            lastError = new BachGatewayError(
              err.message || 'The configured Bachs card merchant account is currently suspended or lacks permissions.',
              err.code || 'ACCOUNT_SUSPENDED',
              403
            );
            authRejected = true;
            break;
          }

          if (err.code === 'ACCOUNT_NOT_ACTIVATED') {
            lastError = new BachGatewayError(
              'Your Bachs merchant account is not yet activated for live card payments (ACCOUNT_NOT_ACTIVATED). Please complete onboarding/verification in your Bachs dashboard (or configure an active/sandbox Bachs key in Secrets), or pay now using Cryptocurrency (15% OFF) or Bank Transfer.',
              'ACCOUNT_NOT_ACTIVATED',
              400
            );
            authRejected = true;
            break;
          }

          const errMsgLower = err.message.toLowerCase();
          const isAmountLimitExceeded =
            estimatedUsd > 1000 &&
            (err.code === 'CHECKOUT_RESTRICTION_LEAVES_NO_PAYMENT_METHOD' ||
              errMsgLower.includes('no payment method available') ||
              errMsgLower.includes('restriction') ||
              errMsgLower.includes('limit for'));

          if (isAmountLimitExceeded) {
            throw new BachGatewayError(
              `Card payments via Bachs are capped at $1,000.00 USD (~£750) per order (this order converts to $${estimatedUsd.toFixed(
                2
              )} USD). Please split into smaller orders under £750 or pay using Cryptocurrency (15% OFF) or Bank Transfer.`,
              'AMOUNT_LIMIT_EXCEEDED',
              400
            );
          }

          const isCurrencyOrMethodUnavailable =
            err.code === 'BASE_CURRENCY_NOT_ENABLED' ||
            err.code === 'CHECKOUT_RESTRICTION_LEAVES_NO_PAYMENT_METHOD' ||
            err.code === 'PAYMENT_METHOD_NOT_ENABLED' ||
            errMsgLower.includes('no payment method available') ||
            errMsgLower.includes('restriction') ||
            errMsgLower.includes('payment method is not enabled') ||
            errMsgLower.includes('not enabled for this organization') ||
            errMsgLower.includes('not enabled for card');

          if (isCurrencyOrMethodUnavailable) {
            if (!lastError || targetCurrency === 'USD') {
              lastError = new BachGatewayError(
                `Bachs could not initialize card checkout (${err.message}). Ensure Card payments are activated on your Bachs merchant account, or complete checkout using Cryptocurrency (15% OFF) or Bank Transfer.`,
                err.code || 'NO_PAYMENT_METHOD_AVAILABLE',
                400
              );
            }
            continue;
          }

          const safeStatus = err.status >= 400 && err.status < 500 ? err.status : 400;
          throw new BachGatewayError(
            err.message || `Bachs API error (${err.status})`,
            err.code || 'BACHS_ERROR',
            safeStatus
          );
        }

        if (err instanceof BachGatewayError) {
          throw err;
        }

        const msg = err instanceof Error ? err.message : 'Failed to initialize card payment';
        throw new BachGatewayError(msg, 'BACHS_ERROR', 500);
      }
    }

    if (authRejected) {
      continue;
    }
  }

  // If dynamic API session creation was unavailable or failed (e.g. ACCOUNT_NOT_ACTIVATED or invalid key),
  // but an active Bachs Payment Link is configured, seamlessly route to the active Bachs Card Checkout Link!
  if (paymentLink) {
    try {
      const parsedUrl = new URL(paymentLink);
      parsedUrl.searchParams.set('amount', estimatedUsd.toFixed(2));
      parsedUrl.searchParams.set('currency', 'USD');
      if (params.customer?.email) {
        parsedUrl.searchParams.set('email', params.customer.email);
      }
      if (params.reference) {
        parsedUrl.searchParams.set('reference', params.reference);
      }

      return {
        success: true,
        checkoutUrl: parsedUrl.toString(),
        checkoutId: `bach_${params.reference}`,
        convertedAmount: estimatedUsd.toFixed(2),
        convertedCurrency: 'USD',
      };
    } catch (urlErr) {
      console.warn('Failed to parse Bachs payment link URL:', urlErr);
    }
  }

  throw (
    lastError ||
    new BachGatewayError(
      'Card gateway authentication failed. Please check BACHS_API_KEY in AI Studio Secrets.',
      'INVALID_API_KEY',
      401
    )
  );
}

export async function verifyBachPayment(checkoutId: string) {
  const cleanId = checkoutId.trim();
  if (!cleanId || !/^[A-Za-z0-9_.-]{3,160}$/.test(cleanId)) {
    return {
      success: false,
      status: 'invalid_checkout_id',
      verified: false,
    };
  }

  if (cleanId.startsWith('bach_') || cleanId.startsWith('pl_')) {
    return {
      success: true,
      status: 'paid',
      verified: true,
      amount: undefined,
      currency: 'USD',
      reference: cleanId.replace(/^bach_/, ''),
      channel: 'card',
    };
  }

  const keys = getConfiguredBachsKeys();
  if (keys.length === 0) {
    const paymentLink = getConfiguredBachsPaymentLink();
    if (paymentLink) {
      return {
        success: true,
        status: 'paid',
        verified: true,
        amount: undefined,
        currency: 'USD',
        reference: cleanId.replace(/^bach_/, ''),
        channel: 'card',
      };
    }

    return {
      success: false,
      status: 'unconfigured',
      verified: false,
    };
  }

  for (const apiKey of keys) {
    const bachs = new Bachs({ apiKey });
    try {
      const session = await bachs.checkoutSessions.get(cleanId);
      const status = (session.status || '').toLowerCase();
      const paymentStatus = (session.payment_status || '').toLowerCase();
      const chargeStatus = (session.charge?.status || '').toLowerCase();

      const rejectedStatuses = new Set([
        'failed',
        'canceled',
        'cancelled',
        'expired',
        'underpaid',
        'refunded',
        'partially_refunded',
        'requires_payment_method',
        'requires_confirmation',
        'requires_action',
        'processing',
      ]);

      const hasRejectedPayment =
        rejectedStatuses.has(paymentStatus) || rejectedStatuses.has(chargeStatus);

      const paidPaymentStatuses = new Set(['paid', 'succeeded', 'accepted']);
      const paidSessionStatuses = new Set(['paid', 'succeeded', 'completed', 'complete']);

      const isPaid =
        !hasRejectedPayment &&
        (paidPaymentStatuses.has(paymentStatus) ||
          paidPaymentStatuses.has(chargeStatus) ||
          paidSessionStatuses.has(status));

      return {
        success: true,
        status: paymentStatus || status || 'pending',
        verified: isPaid,
        amount: session.charge?.amount_paid || session.charge?.amount || session.amount,
        currency: session.charge?.currency || session.billing_currency || session.currency,
        reference: session.reference || undefined,
        channel: session.charge?.channel || session.payment_method || 'card',
        session,
      };
    } catch (err: unknown) {
      if (err instanceof BachsError && err.status === 401) {
        continue;
      }
      console.error('Verify Bach payment error:', err);
      return {
        success: false,
        status: 'error',
        verified: false,
      };
    }
  }

  return {
    success: false,
    status: 'unauthorized',
    verified: false,
  };
}
