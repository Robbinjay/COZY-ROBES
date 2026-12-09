import type { Order, Product } from './types';

export const GA_MEASUREMENT_ID = (process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || '').trim();

export function isValidGaId(id: string): boolean {
  return /^G-[A-Z0-9]{4,20}$/i.test(id);
}

export const isGaEnabled = isValidGaId(GA_MEASUREMENT_ID);

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

const trackedPurchaseIds = new Set<string>();

export function trackPageView(url: string): void {
  if (!isGaEnabled || typeof window === 'undefined' || typeof window.gtag !== 'function') {
    return;
  }
  window.gtag('config', GA_MEASUREMENT_ID, {
    page_path: url,
  });
}

export function trackEvent(eventName: string, params?: Record<string, unknown>): void {
  if (!isGaEnabled || typeof window === 'undefined' || typeof window.gtag !== 'function') {
    return;
  }
  window.gtag('event', eventName, params);
}

export function trackViewItem(product: Product): void {
  trackEvent('view_item', {
    currency: 'GBP',
    value: Number(product.price.toFixed(2)),
    items: [
      {
        item_id: product.id,
        item_name: product.name,
        item_category: product.category,
        price: Number(product.price.toFixed(2)),
        quantity: 1,
      },
    ],
  });
}

export function trackAddToCart(params: {
  productId: string;
  name: string;
  category?: string;
  price: number;
  quantity: number;
  variant?: string;
}): void {
  trackEvent('add_to_cart', {
    currency: 'GBP',
    value: Number((params.price * params.quantity).toFixed(2)),
    items: [
      {
        item_id: params.productId,
        item_name: params.name,
        item_category: params.category,
        item_variant: params.variant,
        price: Number(params.price.toFixed(2)),
        quantity: params.quantity,
      },
    ],
  });
}

export function trackRemoveFromCart(params: {
  productId: string;
  name: string;
  price: number;
  quantity: number;
  variant?: string;
}): void {
  trackEvent('remove_from_cart', {
    currency: 'GBP',
    value: Number((params.price * params.quantity).toFixed(2)),
    items: [
      {
        item_id: params.productId,
        item_name: params.name,
        item_variant: params.variant,
        price: Number(params.price.toFixed(2)),
        quantity: params.quantity,
      },
    ],
  });
}

export function trackBeginCheckout(
  items: { productId: string; name: string; price: number; quantity: number; color?: string; size?: string }[],
  subtotal: number
): void {
  if (items.length === 0) return;
  trackEvent('begin_checkout', {
    currency: 'GBP',
    value: Number(subtotal.toFixed(2)),
    items: items.map((item) => ({
      item_id: item.productId,
      item_name: item.name,
      item_variant: [item.color, item.size].filter(Boolean).join(' / ') || undefined,
      price: Number(item.price.toFixed(2)),
      quantity: item.quantity,
    })),
  });
}

export function trackPurchase(order: Order): void {
  if (!order?.id || trackedPurchaseIds.has(order.id)) return;
  trackedPurchaseIds.add(order.id);

  trackEvent('purchase', {
    transaction_id: order.id,
    currency: 'GBP',
    value: Number(order.total.toFixed(2)),
    shipping: Number((order.shippingCost || 0).toFixed(2)),
    tax: Number((order.tax || 0).toFixed(2)),
    items: order.items.map((item) => ({
      item_id: item.productId,
      item_name: item.name,
      item_variant: [item.color, item.size].filter(Boolean).join(' / ') || undefined,
      price: Number(item.price.toFixed(2)),
      quantity: item.quantity,
    })),
  });
}

export function trackSearch(searchTerm: string): void {
  const clean = searchTerm.trim();
  if (!clean) return;
  trackEvent('search', {
    search_term: clean,
  });
}
