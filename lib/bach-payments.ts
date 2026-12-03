// lib/bach-payments.ts
import { Bachs, BachsError } from 'bachs-sdk';

interface ExchangeRateCache {
  rate: number;
  timestamp: number;
}

let exchangeRateCache: ExchangeRateCache | null = null;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

export async function getGbpToUsdRate(): Promise<number> {
  const now = Date.now();
  if (exchangeRateCache && now - exchangeRateCache.timestamp < CACHE_TTL_MS) {
    return exchangeRateCache.rate;
  }

  try {
    const res = await fetch('https://open.er-api.com/v6/latest/GBP', { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to fetch exchange rate');
    const data = await res.json();
    const rate = data?.rates?.USD;
    if (typeof rate === 'number' && rate > 0) {
      exchangeRateCache = { rate, timestamp: now };
      return rate;
    }
  } catch (err) {
    console.warn('Exchange rate fetch warning, using fallback rate 1.33:', err);
  }

  return 1.33;
}

export function getConfiguredBachsKeys(): string[] {
  const candidates = [
    process.env.BACHS_API_KEY,
    process.env.BACH_SECRET_KEY,
    process.env.BACH_API_KEY,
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
      cleaned.includes('MY_BACHS')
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
  if (keys.length === 0) {
    throw new BachGatewayError(
      'Credit card gateway is not configured. Please add a valid BACHS_API_KEY (or BACH_SECRET_KEY) in AI Studio Secrets, or complete your order using Cryptocurrency (15% OFF) or Bank Transfer.',
      'MISSING_API_KEY',
      400
    );
  }

  const originalCurrency = params.currency || 'GBP';
  const originalAmount = params.amount;

  // Convert to USD since Bachs supported fiat settlement currencies include USD
  const rate = await getGbpToUsdRate();
  const convertedAmountNum = Math.round(originalAmount * rate * 100) / 100;
  const convertedAmountStr = convertedAmountNum.toFixed(2);
  const convertedCurrency = 'USD';

  let lastError: BachGatewayError | null = null;

  for (const apiKey of keys) {
    const bachs = new Bachs({ apiKey });

    try {
      const pricingPayload = {
        pricing_type: 'fixed' as const,
        amount: convertedAmountStr,
        currency: convertedCurrency,
      };

      const session = await bachs.checkoutSessions.create({
        pricing: pricingPayload as unknown as { pricing_type: 'fixed'; amount: string },
        billing_currency: convertedCurrency,
        allowed_payment_method_types: ['card'],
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
          chargedCurrency: convertedCurrency,
          chargedAmount: convertedAmountStr,
          exchangeRate: rate.toFixed(4),
          ...(params.metadata || {}),
        },
      });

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
        convertedCurrency,
      };
    } catch (err: unknown) {
      if (err instanceof BachsError) {
        const isAuthFailure =
          err.status === 401 ||
          err.code === 'UNAUTHORIZED' ||
          err.message.toLowerCase().includes('invalid api key');

        if (isAuthFailure) {
          lastError = new BachGatewayError(
            'Card gateway authentication failed because the configured Bachs API key (BACHS_API_KEY / BACH_SECRET_KEY) was rejected as invalid. Please update it with an active key from your Bachs dashboard in AI Studio Secrets.',
            'INVALID_API_KEY',
            401
          );
          continue;
        }

        if (err.code === 'ACCOUNT_SUSPENDED' || err.status === 403) {
          throw new BachGatewayError(
            err.message || 'The configured Bachs card merchant account is currently suspended or lacks permissions.',
            err.code || 'ACCOUNT_SUSPENDED',
            403
          );
        }

        const safeStatus = err.status >= 400 && err.status < 500 ? err.status : 400;
        throw new BachGatewayError(err.message || `Bachs API error (${err.status})`, err.code || 'BACHS_ERROR', safeStatus);
      }

      if (err instanceof BachGatewayError) {
        throw err;
      }

      const msg = err instanceof Error ? err.message : 'Failed to initialize card payment';
      throw new BachGatewayError(msg, 'BACHS_ERROR', 500);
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
  const keys = getConfiguredBachsKeys();
  if (keys.length === 0) {
    return {
      success: false,
      status: 'unconfigured',
      verified: false,
    };
  }

  const cleanId = checkoutId.trim();
  if (!cleanId || !/^[A-Za-z0-9_.-]{3,160}$/.test(cleanId)) {
    return {
      success: false,
      status: 'invalid_checkout_id',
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
