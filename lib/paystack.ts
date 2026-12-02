// lib/paystack.ts
import crypto from 'crypto';

const PAYSTACK_BASE_URL = 'https://api.paystack.co';

interface ExchangeRateCache {
  rates: Record<string, number>;
  timestamp: number;
}

let exchangeRateCache: ExchangeRateCache | null = null;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

const FALLBACK_GBP_RATES: Record<string, number> = {
  GBP: 1,
  USD: 1.33,
  NGN: 2100,
  GHS: 20,
  KES: 170,
  ZAR: 24,
};

export class PaystackGatewayError extends Error {
  code: string;
  status: number;

  constructor(message: string, code = 'PAYSTACK_ERROR', status = 502) {
    super(message);
    this.name = 'PaystackGatewayError';
    this.code = code;
    this.status = status;
  }
}

function cleanEnvKey(raw?: string): string {
  if (!raw) return '';
  const cleaned = raw.trim().replace(/^["']|["']$/g, '');
  if (
    !cleaned ||
    cleaned.includes('your_paystack') ||
    cleaned.includes('your-paystack') ||
    cleaned.includes('MY_PAYSTACK')
  ) {
    return '';
  }
  return cleaned;
}

export function getPaystackKeys(): {
  publicKey: string;
  secretKey: string;
} {
  const publicKey =
    cleanEnvKey(process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY) ||
    cleanEnvKey(process.env.PAYSTACK_PUBLIC_KEY);
  const secretKey = cleanEnvKey(process.env.PAYSTACK_SECRET_KEY);

  if (!secretKey || !publicKey) {
    throw new PaystackGatewayError(
      'Paystack API keys are not configured. Please add both NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY (or PAYSTACK_PUBLIC_KEY) and PAYSTACK_SECRET_KEY in AI Studio Secrets.',
      'MISSING_PAYSTACK_KEYS',
      503
    );
  }

  if (!publicKey.startsWith('pk_') || !secretKey.startsWith('sk_')) {
    throw new PaystackGatewayError(
      'Invalid Paystack key format. Public key must start with "pk_" (e.g., pk_live_...) and Secret key must start with "sk_" (e.g., sk_live_...).',
      'INVALID_KEY_FORMAT',
      500
    );
  }

  const publicIsLive = publicKey.startsWith('pk_live_');
  const secretIsLive = secretKey.startsWith('sk_live_');
  if (publicIsLive !== secretIsLive) {
    throw new PaystackGatewayError(
      'Paystack key mismatch: your public key and secret key must both be live keys (pk_live_ / sk_live_) or both be test keys (pk_test_ / sk_test_).',
      'KEY_MODE_MISMATCH',
      500
    );
  }

  return { publicKey, secretKey };
}

async function getGbpRates(): Promise<Record<string, number>> {
  const now = Date.now();
  if (exchangeRateCache && now - exchangeRateCache.timestamp < CACHE_TTL_MS) {
    return exchangeRateCache.rates;
  }

  try {
    const res = await fetch('https://open.er-api.com/v6/latest/GBP', {
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.rates && typeof data.rates === 'object') {
        exchangeRateCache = {
          rates: { ...FALLBACK_GBP_RATES, ...data.rates, GBP: 1 },
          timestamp: now,
        };
        return exchangeRateCache.rates;
      }
    }
  } catch (err) {
    console.warn('Exchange rate fetch warning, using fallback GBP rates:', err);
  }

  return FALLBACK_GBP_RATES;
}

export interface InitializePaystackParams {
  amountGbp: number;
  email: string;
  reference: string;
  callbackUrl: string;
  customerName?: string;
  phone?: string;
  metadata?: Record<string, string | number | boolean>;
}

function isCurrencyOrChannelUnsupportedError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('currency not supported') ||
    lower.includes('invalid currency') ||
    lower.includes('currency is not supported') ||
    lower.includes('unsupported currency') ||
    lower.includes('no active channel')
  );
}

export async function initializePaystackTransaction(params: InitializePaystackParams) {
  const { publicKey, secretKey } = getPaystackKeys();
  const rates = await getGbpRates();

  const preferredCurrency = cleanEnvKey(process.env.PAYSTACK_CURRENCY).toUpperCase();
  const currencyCandidates = preferredCurrency
    ? [preferredCurrency]
    : ['GBP', 'USD', 'NGN', 'GHS', 'KES', 'ZAR'];

  const configuredChannels = cleanEnvKey(process.env.PAYSTACK_CHANNELS)
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);

  let lastError: PaystackGatewayError | null = null;

  for (const targetCurrency of currencyCandidates) {
    const rate = rates[targetCurrency] || FALLBACK_GBP_RATES[targetCurrency] || 1;
    const convertedAmount =
      targetCurrency === 'GBP'
        ? Math.round(params.amountGbp * 100) / 100
        : Math.round(params.amountGbp * rate * 100) / 100;
    const amountSubunit = Math.max(100, Math.round(convertedAmount * 100));

    const payload: Record<string, unknown> = {
      email: params.email.trim(),
      amount: amountSubunit,
      currency: targetCurrency,
      reference: params.reference,
      callback_url: params.callbackUrl,
      metadata: {
        orderRef: params.reference,
        customerName: params.customerName || 'Customer',
        phone: params.phone || '',
        originalCurrency: 'GBP',
        originalAmount: params.amountGbp.toFixed(2),
        chargedCurrency: targetCurrency,
        chargedAmount: convertedAmount.toFixed(2),
        exchangeRate: rate.toFixed(4),
        ...(params.metadata || {}),
      },
    };

    if (configuredChannels.length > 0) {
      payload.channels = configuredChannels;
    }

    const response = await fetch(`${PAYSTACK_BASE_URL}/transaction/initialize`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
    });

    const json = await response.json().catch(() => null);
    const message = json?.message || `Paystack API error (${response.status})`;

    if (!response.ok || !json?.status || !json?.data?.authorization_url) {
      if (response.status === 401 || message.toLowerCase().includes('invalid key')) {
        throw new PaystackGatewayError(
          'Paystack rejected the configured PAYSTACK_SECRET_KEY. Please verify your live Secret Key in AI Studio Secrets.',
          'INVALID_PAYSTACK_SECRET_KEY',
          401
        );
      }

      if (!preferredCurrency && isCurrencyOrChannelUnsupportedError(message)) {
        lastError = new PaystackGatewayError(message, 'UNSUPPORTED_CURRENCY_OR_CHANNEL', 400);
        continue;
      }

      throw new PaystackGatewayError(message, 'PAYSTACK_INIT_ERROR', response.status >= 400 ? response.status : 502);
    }

    return {
      success: true,
      publicKey,
      accessCode: String(json.data.access_code || ''),
      authorizationUrl: String(json.data.authorization_url),
      reference: String(json.data.reference || params.reference),
      amountSubunit,
      currency: targetCurrency,
      convertedAmount: convertedAmount.toFixed(2),
    };
  }

  throw (
    lastError ||
    new PaystackGatewayError(
      'Unable to find a supported settlement currency for your Paystack merchant account.',
      'UNSUPPORTED_CURRENCY',
      400
    )
  );
}

export async function verifyPaystackTransaction(reference: string) {
  const { secretKey } = getPaystackKeys();
  const cleanRef = reference.trim();

  if (!/^[A-Za-z0-9_.-]{3,120}$/.test(cleanRef)) {
    throw new PaystackGatewayError('Invalid Paystack transaction reference', 'INVALID_REFERENCE', 400);
  }

  const response = await fetch(
    `${PAYSTACK_BASE_URL}/transaction/verify/${encodeURIComponent(cleanRef)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        Accept: 'application/json',
      },
      cache: 'no-store',
    }
  );

  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.status || !json?.data) {
    const message = json?.message || `Paystack verification failed (${response.status})`;
    return {
      success: false,
      verified: false,
      status: 'failed',
      message,
    };
  }

  const tx = json.data;
  const txStatus = String(tx.status || '').toLowerCase();
  const isPaid = txStatus === 'success';

  return {
    success: true,
    verified: isPaid,
    status: txStatus || 'unknown',
    reference: String(tx.reference || cleanRef),
    amountSubunit: Number(tx.amount || 0),
    currency: String(tx.currency || ''),
    channel: String(tx.channel || 'card'),
    gatewayResponse: String(tx.gateway_response || ''),
    paidAt: tx.paid_at ? String(tx.paid_at) : undefined,
    customerEmail: tx.customer?.email ? String(tx.customer.email) : undefined,
    metadata: tx.metadata || {},
  };
}

export function verifyPaystackWebhookSignature(
  rawBody: string,
  signatureHeader: string | null
): boolean {
  if (!signatureHeader) return false;
  let secretKey = '';
  try {
    secretKey = getPaystackKeys().secretKey;
  } catch {
    return false;
  }

  const expectedHex = crypto
    .createHmac('sha512', secretKey)
    .update(rawBody)
    .digest('hex');

  const provided = Buffer.from(signatureHeader.trim().toLowerCase(), 'utf8');
  const expected = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  if (provided.length !== expected.length || provided.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(provided, expected);
}
