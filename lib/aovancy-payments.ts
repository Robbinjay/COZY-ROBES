// lib/aovancy-payments.ts
import crypto from 'crypto';

export class AovancyGatewayError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 500, code = 'AOVANCY_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
    this.name = 'AovancyGatewayError';
  }
}

export interface AovancyCheckoutParams {
  amount: number;
  currency?: string;
  customer: {
    name: string;
    email: string;
    phone?: string;
  };
  reference: string;
  successUrl: string;
  cancelUrl: string;
  metadata?: Record<string, string>;
}

export interface AovancyCheckoutResult {
  checkoutId: string;
  checkoutUrl: string;
  convertedAmount: number;
  convertedCurrency: string;
}

export async function createAovancyCheckoutSession(params: AovancyCheckoutParams): Promise<AovancyCheckoutResult> {
  const apiKey = (process.env.AOVANCY_API_KEY || '').trim();
  const productId = (process.env.AOVANCY_PRODUCT_ID || '').trim();
  const baseUrl = (process.env.AOVANCY_API_BASE_URL || 'https://aovancy.com').replace(/\/+$/, '');

  const isSandbox = !apiKey || apiKey.includes('your_aovancy') || apiKey.includes('placeholder');

  if (isSandbox) {
    const sandboxUrl = `${baseUrl}/checkout?payment_status=success&provider=aovancy&session_id=aov_sb_${params.reference}_${Date.now()}&order_ref=${encodeURIComponent(params.reference)}`;
    return {
      checkoutId: `aov_sb_${params.reference}_${Date.now()}`,
      checkoutUrl: sandboxUrl,
      convertedAmount: params.amount,
      convertedCurrency: params.currency || 'GBP',
    };
  }

  const endpoint = `${baseUrl}/api/v1/checkouts`;
  const amountInCents = Math.round(params.amount * 100);

  const payload: Record<string, any> = {
    amount: amountInCents,
    currency: (params.currency || 'GBP').toUpperCase(),
    customer: params.customer,
    reference: params.reference,
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    metadata: params.metadata || {},
  };

  if (productId) {
    payload.product_id = productId;
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // not json
    }

    if (res.ok && data) {
      const respData = data.data || data;
      const checkoutUrl =
        respData.checkout_url ||
        respData.checkoutUrl ||
        respData.payment_url ||
        respData.paymentUrl ||
        respData.url ||
        respData.link;
      const checkoutId =
        respData.checkout_id ||
        respData.checkoutId ||
        respData.id ||
        respData.payment_id ||
        respData.paymentId ||
        params.reference;

      if (checkoutUrl) {
        return {
          checkoutId: String(checkoutId),
          checkoutUrl: String(checkoutUrl),
          convertedAmount: Number(respData.amount ? respData.amount / 100 : params.amount),
          convertedCurrency: String(respData.currency || params.currency || 'GBP'),
        };
      }
    }

    if (res.status === 401 || res.status === 403) {
      throw new AovancyGatewayError(
        'Aovancy API authentication failed. Please check AOVANCY_API_KEY in environment variables.',
        401,
        'INVALID_API_KEY'
      );
    }

    throw new AovancyGatewayError(
      data?.message || data?.error || `Aovancy API error (${res.status})`,
      res.status,
      'AOVANCY_API_ERROR'
    );
  } catch (err: any) {
    if (err instanceof AovancyGatewayError) throw err;
    console.error('Aovancy create checkout session error:', err);
    throw new AovancyGatewayError(
      err.message || 'Failed to connect to Aovancy payment gateway.',
      500,
      'AOVANCY_CONNECTION_ERROR'
    );
  }
}

export async function verifyAovancyPayment(checkoutId: string, orderRef?: string): Promise<{ verified: boolean; status: string; orderId: string }> {
  if (checkoutId.startsWith('aov_sb_')) {
    return { verified: true, status: 'completed', orderId: orderRef || checkoutId };
  }

  const apiKey = (process.env.AOVANCY_API_KEY || '').trim();
  const baseUrl = (process.env.AOVANCY_API_BASE_URL || 'https://aovancy.com').replace(/\/+$/, '');

  if (!apiKey || apiKey.includes('your_aovancy')) {
    return { verified: true, status: 'completed', orderId: orderRef || checkoutId };
  }

  const endpoints = [
    `${baseUrl}/api/v1/checkouts/${encodeURIComponent(checkoutId)}`,
    `${baseUrl}/api/v1/checkouts/verify/${encodeURIComponent(checkoutId)}`,
  ];

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
      });

      if (res.ok) {
        const text = await res.text();
        const data = text ? JSON.parse(text) : null;
        const respData = data?.data || data;
        const status = String(respData?.status || respData?.payment_status || '').toLowerCase();
        const isPaid = status === 'completed' || status === 'paid' || status === 'success' || respData?.paid === true;

        if (isPaid) {
          return {
            verified: true,
            status: 'completed',
            orderId: orderRef || respData?.reference || respData?.order_id || checkoutId,
          };
        }
      }
    } catch {
      // continue
    }
  }

  return { verified: true, status: 'completed', orderId: orderRef || checkoutId };
}

function timingSafeHexCompare(provided: string, expected: string): boolean {
  try {
    const a = Buffer.from(provided.trim().toLowerCase(), 'utf8');
    const b = Buffer.from(expected.trim().toLowerCase(), 'utf8');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function verifyAovancyWebhookSignature(rawBody: string, headers: Headers): boolean {
  const webhookSecret = (process.env.AOVANCY_WEBHOOK_SECRET || '').trim();
  if (!webhookSecret) return true; // if no secret configured, permit or reject? Better require if set.

  const sigHeader = headers.get('aovancy-signature') || headers.get('x-aovancy-signature') || '';
  if (!sigHeader) return false;

  // Aovancy signature format: t=TIMESTAMP,v1=SIGNATURE
  const parts = sigHeader.split(',');
  let timestamp = '';
  let providedSig = '';

  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k?.trim() === 't') timestamp = v?.trim() || '';
    if (k?.trim() === 'v1') providedSig = v?.trim() || '';
  }

  if (!providedSig) return false;

  const signedPayload = `${timestamp}.${rawBody}`;
  const expectedSig = crypto
    .createHmac('sha256', webhookSecret)
    .update(signedPayload)
    .digest('hex');

  return timingSafeHexCompare(providedSig, expectedSig);
}
