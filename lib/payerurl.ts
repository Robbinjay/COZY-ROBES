// lib/payerurl.ts
import crypto from 'crypto';
import { getServerOrderByTxnId } from './server-orders';

const PAYERURL_BASE_URL = 'https://api-v2.payerurl.com/api';

const COIN_META: Record<
  string,
  { symbol: string; network: string; decimals: number; apiSlug: string; sandboxAddress: string; fallbackGbpRate: number }
> = {
  btc: {
    symbol: 'BTC',
    network: 'Bitcoin',
    decimals: 8,
    apiSlug: 'btc',
    sandboxAddress: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
    fallbackGbpRate: 76000,
  },
  'usdt-trc20': {
    symbol: 'USDT',
    network: 'TRC20',
    decimals: 2,
    apiSlug: 'usdt',
    sandboxAddress: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
    fallbackGbpRate: 0.79,
  },
  eth: {
    symbol: 'ETH',
    network: 'ERC20',
    decimals: 6,
    apiSlug: 'eth',
    sandboxAddress: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
    fallbackGbpRate: 2800,
  },
  usdc: {
    symbol: 'USDC',
    network: 'ERC20',
    decimals: 2,
    apiSlug: 'usdc',
    sandboxAddress: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
    fallbackGbpRate: 0.79,
  },
};

export function getCoinMeta(coinSlug: string) {
  const key = (coinSlug || 'usdt-trc20').toLowerCase();
  return COIN_META[key] || COIN_META['usdt-trc20'];
}

export function getPayerUrlKeys() {
  const publicKey = (process.env.PAYERURL_PUBLIC_KEY || '').trim();
  const secretKey = (process.env.PAYERURL_SECRET_KEY || '').trim();
  return { publicKey, secretKey };
}

export function isPayerUrlSandbox(): boolean {
  const { publicKey, secretKey } = getPayerUrlKeys();
  return (
    !publicKey ||
    !secretKey ||
    publicKey.includes('your_payerurl') ||
    secretKey.includes('your_payerurl')
  );
}

export function buildSortedQueryString(params: Record<string, string | number | boolean | undefined>): string {
  const sortedKeys = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null)
    .sort();
  const searchParams = new URLSearchParams();
  for (const key of sortedKeys) {
    searchParams.append(key, String(params[key]));
  }
  return searchParams.toString();
}

export function signPayerUrlParams(params: Record<string, string | number | boolean | undefined>) {
  const { publicKey, secretKey } = getPayerUrlKeys();
  const queryStr = buildSortedQueryString(params);
  const signature = crypto
    .createHmac('sha256', secretKey || 'sandbox_secret')
    .update(queryStr)
    .digest('hex');
  const authToken = Buffer.from(`${publicKey}:${signature}`).toString('base64');
  return { queryStr, signature, authToken };
}

export function extractTxnId(data: any): string | null {
  const direct =
    data?.txn_id ||
    data?.transaction_id ||
    data?.txnid ||
    data?.id ||
    data?.data?.txn_id ||
    data?.data?.transaction_id ||
    data?.data?.id;

  if (direct && typeof direct === 'string') {
    return direct.trim();
  }

  const redirectUrl =
    data?.redirectTO ||
    data?.redirect_to ||
    data?.redirectUrl ||
    data?.url ||
    data?.checkout_url ||
    data?.data?.redirectTO ||
    data?.data?.redirect_to;

  if (redirectUrl && typeof redirectUrl === 'string') {
    try {
      const parsed = new URL(redirectUrl);
      const fromQuery =
        parsed.searchParams.get('txn_id') ||
        parsed.searchParams.get('transaction_id') ||
        parsed.searchParams.get('id');
      if (fromQuery) return fromQuery.trim();

      const segments = parsed.pathname.split('/').filter(Boolean);
      const lastSegment = segments[segments.length - 1];
      if (lastSegment && lastSegment !== 'payment') {
        return lastSegment.trim();
      }
    } catch {
      const match = redirectUrl.match(/([a-zA-Z0-9_-]{8,})\/?$/);
      if (match?.[1]) return match[1];
    }
  }

  return null;
}

async function fetchLiveCoinGbpRate(coinSlug: string): Promise<number> {
  const meta = getCoinMeta(coinSlug);
  const cgIdMap: Record<string, string> = {
    btc: 'bitcoin',
    eth: 'ethereum',
    'usdt-trc20': 'tether',
    usdc: 'usd-coin',
  };
  const cgId = cgIdMap[coinSlug.toLowerCase()] || 'tether';

  try {
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${cgId}&vs_currencies=gbp`,
      { next: { revalidate: 120 } }
    );
    if (res.ok) {
      const data = await res.json();
      const rate = data?.[cgId]?.gbp;
      if (typeof rate === 'number' && rate > 0) {
        return rate;
      }
    }
  } catch {
    // fallback below
  }
  return meta.fallbackGbpRate;
}

export function calculateExactCoinAmount(params: {
  fiatAmount: number;
  exchangeRate?: number;
  fee?: number;
  decimals: number;
  directCoinAmount?: string | number;
}): string {
  const { fiatAmount, exchangeRate, fee = 0, decimals, directCoinAmount } = params;

  if (directCoinAmount !== undefined && directCoinAmount !== null && !Number.isNaN(Number(directCoinAmount))) {
    const base = Number(directCoinAmount);
    if (base > 0) {
      return (base + Number(fee || 0)).toFixed(decimals);
    }
  }

  if (exchangeRate && exchangeRate > 0) {
    const converted = fiatAmount / exchangeRate;
    const totalCoin = converted + Number(fee || 0);
    return totalCoin.toFixed(decimals);
  }

  return fiatAmount.toFixed(decimals);
}

export async function getPayerUrlDepositDetails(
  coinSlug: string,
  txnId: string,
  fiatAmount = 0
) {
  const { publicKey } = getPayerUrlKeys();
  const meta = getCoinMeta(coinSlug);
  const defaultExpiresAt = new Date(Date.now() + 20 * 60 * 1000).toISOString();

  if (isPayerUrlSandbox() || txnId.startsWith('txn_payerurl_sandbox_')) {
    const rate = await fetchLiveCoinGbpRate(coinSlug);
    const coinAmount = calculateExactCoinAmount({
      fiatAmount,
      exchangeRate: rate,
      fee: 0,
      decimals: meta.decimals,
    });

    return {
      success: true,
      sandbox: true,
      txn_id: txnId,
      deposit_address: meta.sandboxAddress,
      coin_amount: coinAmount,
      coin_symbol: meta.symbol,
      network: meta.network,
      exchange_rate: rate,
      expires_at: defaultExpiresAt,
    };
  }

  const targetSlug = meta.apiSlug || coinSlug;
  const endpoint = `${PAYERURL_BASE_URL}/payment/${encodeURIComponent(targetSlug)}/${encodeURIComponent(txnId)}`;
  const { authToken } = signPayerUrlParams({ coin: targetSlug, txn_id: txnId });

  try {
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'X-Public-Key': publicKey,
        Accept: 'application/json',
      },
      cache: 'no-store',
    });

    const raw = await res.json();
    const payload = raw?.data || raw;

    if (!res.ok || !payload) {
      throw new Error(payload?.message || payload?.error || `PayerURL deposit details HTTP ${res.status}`);
    }

    const depositAddress =
      payload.address ||
      payload.deposit_address ||
      payload.wallet_address ||
      payload.pay_address ||
      payload.to_address;

    if (!depositAddress) {
      throw new Error('PayerURL deposit response missing wallet address');
    }

    const decimals = Number(payload.decimals ?? payload.currency_decimals ?? meta.decimals);
    const exchangeRate = Number(
      payload.rate || payload.exchange_rate || payload.price || payload.coin_price || 0
    );
    const gatewayFee = Number(payload.fee || payload.gateway_fee || payload.network_fee || 0);
    const directAmount =
      payload.coin_amount || payload.pay_amount || payload.amount_crypto || payload.crypto_amount;

    const coinAmount = calculateExactCoinAmount({
      fiatAmount,
      exchangeRate: exchangeRate > 0 ? exchangeRate : undefined,
      fee: gatewayFee,
      decimals: Number.isFinite(decimals) ? decimals : meta.decimals,
      directCoinAmount: directAmount,
    });

    const rawExpire = payload.expires_at || payload.expire_at || payload.expiry || payload.expired_at;
    let expiresAt = defaultExpiresAt;
    if (rawExpire) {
      const parsedDate = typeof rawExpire === 'number'
        ? new Date(rawExpire > 1e12 ? rawExpire : rawExpire * 1000)
        : new Date(rawExpire);
      if (!Number.isNaN(parsedDate.getTime()) && parsedDate.getTime() > Date.now()) {
        expiresAt = parsedDate.toISOString();
      }
    }

    return {
      success: true,
      sandbox: false,
      txn_id: txnId,
      deposit_address: String(depositAddress),
      coin_amount: coinAmount,
      coin_symbol: String(payload.coin_symbol || payload.symbol || meta.symbol).toUpperCase(),
      network: String(payload.network || payload.chain || meta.network),
      exchange_rate: exchangeRate || undefined,
      expires_at: expiresAt,
    };
  } catch (err: any) {
    console.error('PayerURL getPayerUrlDepositDetails error:', err);
    throw new Error(err.message || 'Unable to generate on-chain deposit address from PayerURL.');
  }
}

export async function createPayerUrlPaymentSession(params: {
  amount: number;
  currency: string;
  orderReference: string;
  coinSlug: string;
  customerEmail: string;
  firstName?: string;
  lastName?: string;
  notifyUrl: string;
  successUrl: string;
  cancelUrl: string;
}) {
  const { publicKey } = getPayerUrlKeys();
  const meta = getCoinMeta(params.coinSlug);

  if (isPayerUrlSandbox()) {
    const mockTxnId = `txn_payerurl_sandbox_${crypto.randomBytes(6).toString('hex')}`;
    const depositDetails = await getPayerUrlDepositDetails(params.coinSlug, mockTxnId, params.amount);
    return {
      ...depositDetails,
      success: true,
      sandbox: true,
      txn_id: mockTxnId,
    };
  }

  const requestArgs: Record<string, string | number> = {
    order_id: params.orderReference,
    amount: Number(params.amount).toFixed(2),
    currency: (params.currency || 'gbp').toLowerCase(),
    billing_fname: params.firstName || 'Customer',
    billing_lname: params.lastName || 'CozyCorobes',
    billing_email: params.customerEmail,
    redirect_to: params.successUrl,
    cancel_url: params.cancelUrl,
    notify_url: params.notifyUrl,
    type: 'api',
  };

  const { queryStr, signature, authToken } = signPayerUrlParams(requestArgs);

  const res = await fetch(`${PAYERURL_BASE_URL}/payment`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      Authorization: `Bearer ${authToken}`,
      'X-Public-Key': publicKey,
      'X-Signature': signature,
      Accept: 'application/json',
    },
    body: queryStr,
    cache: 'no-store',
  });

  const data = await res.json();
  if (!res.ok || !data) {
    throw new Error(data?.message || data?.error || `PayerURL API error (${res.status})`);
  }

  const txnId = extractTxnId(data);
  if (!txnId) {
    throw new Error('PayerURL response missing txn_id or redirectTO URL');
  }

  // Immediately fetch dedicated coin deposit details server-side (zero external redirects)
  const depositDetails = await getPayerUrlDepositDetails(meta.apiSlug, txnId, params.amount);

  return {
    ...depositDetails,
    success: true,
    sandbox: false,
    txn_id: txnId,
  };
}

export async function checkPayerUrlStatus(txnId: string, orderNumber?: string) {
  const { publicKey } = getPayerUrlKeys();

  // In sandbox mode, check server-side order status (NEVER auto-confirm unpaid orders!)
  if (isPayerUrlSandbox() || txnId.startsWith('txn_payerurl_sandbox_')) {
    const existing = getServerOrderByTxnId(txnId);
    const isPaid = existing?.paymentStatus === 'paid' && existing?.orderFinalized === true;
    return {
      success: true,
      status: isPaid ? '1' : '0',
      paid: isPaid,
      sandbox: true,
    };
  }

  const params: Record<string, string> = { txn_id: txnId };
  if (orderNumber) {
    params.order_id = orderNumber;
  }
  const { queryStr, signature, authToken } = signPayerUrlParams(params);

  try {
    const endpoint = `${PAYERURL_BASE_URL}/get-status?${queryStr}`;
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'X-Public-Key': publicKey,
        'X-Signature': signature,
        Accept: 'application/json',
      },
      cache: 'no-store',
    });

    const data = await res.json();
    const rawStatus = data?.status ?? data?.data?.status ?? '0';
    const status = String(rawStatus).toLowerCase();
    const isPaid = status === '1' || status === 'paid' || status === 'completed';

    return {
      success: true,
      status: isPaid ? '1' : status,
      paid: isPaid,
      sandbox: false,
      data,
    };
  } catch (err) {
    console.warn('PayerURL status check error:', err);
    return {
      success: false,
      status: '0',
      paid: false,
      sandbox: false,
    };
  }
}

function timingSafeHexCompare(provided: string, expected: string): boolean {
  const a = Buffer.from(provided.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyPayerUrlWebhookSignature(
  rawBody: string,
  headers: Headers,
  parsedParams?: Record<string, any>
): boolean {
  const { publicKey, secretKey } = getPayerUrlKeys();
  if (!secretKey) return false;

  const authHeader = headers.get('authorization');
  const directSigHeader =
    headers.get('x-signature') ||
    headers.get('x-payerurl-signature');

  let providedSig = directSigHeader || '';

  // Support PayerURL Bearer base64(publicKey:hmacSignature) format
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    try {
      const decoded = Buffer.from(token, 'base64').toString('utf8');
      if (decoded.includes(':')) {
        const [hdrPubKey, hdrSig] = decoded.split(':');
        if (publicKey && hdrPubKey !== publicKey) {
          return false;
        }
        providedSig = hdrSig;
      } else if (!providedSig) {
        providedSig = token;
      }
    } catch {
      if (!providedSig) providedSig = token;
    }
  }

  if (!providedSig) return false;

  // 1. Verify HMAC-SHA256 over raw body string
  const expectedRawHmac = crypto.createHmac('sha256', secretKey).update(rawBody).digest('hex');
  if (timingSafeHexCompare(providedSig, expectedRawHmac)) {
    return true;
  }

  // 2. Verify HMAC-SHA256 over ksort'd query string (PayerURL v2 PHP format)
  if (parsedParams && typeof parsedParams === 'object') {
    const cleanParams: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(parsedParams)) {
      if (k !== 'signature' && v !== undefined && v !== null && typeof v !== 'object') {
        cleanParams[k] = v as string | number | boolean;
      }
    }
    const sortedQuery = buildSortedQueryString(cleanParams);
    const expectedSortedHmac = crypto
      .createHmac('sha256', secretKey)
      .update(sortedQuery)
      .digest('hex');

    if (timingSafeHexCompare(providedSig, expectedSortedHmac)) {
      return true;
    }
  }

  return false;
}
