// lib/server-orders.ts
import fs from 'fs';
import path from 'path';

export interface ServerOrderItem {
  productId: string;
  name: string;
  color: string;
  size: string;
  quantity: number;
  price: number;
  image: string;
}

export interface ServerOrder {
  orderNumber: string;
  txnId?: string;
  coinSlug?: string;
  paymentMethod: 'crypto' | 'bank_transfer' | 'card' | 'aovancy_card';
  paymentStatus: 'pending_payment' | 'paid' | 'expired' | 'failed';
  orderFinalized: boolean;
  paidNotificationSent: boolean;
  expectedAmountSubunit?: number;
  chargedCurrency?: string;
  chargedAmount?: string;
  customerInfo: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    address: string;
    city: string;
    postcode: string;
    country: string;
  };
  shippingMethod: {
    label: string;
    cost: number;
  };
  items: ServerOrderItem[];
  subtotal: number;
  discount: number;
  shippingCost: number;
  total: number;
  depositDetails?: {
    deposit_address: string;
    coin_amount: string;
    coin_symbol: string;
    network: string;
    expires_at: string;
    sandbox?: boolean;
  };
  createdAt: string;
  paidAt?: string;
}

const STORE_FILE = path.join('/tmp', 'cozycorobes-server-orders.json');

interface GlobalOrderStore {
  __cozyServerOrders?: Map<string, ServerOrder>;
}

const g = globalThis as unknown as GlobalOrderStore;

function getOrderMap(): Map<string, ServerOrder> {
  if (!g.__cozyServerOrders) {
    g.__cozyServerOrders = new Map<string, ServerOrder>();
    try {
      if (fs.existsSync(STORE_FILE)) {
        const raw = fs.readFileSync(STORE_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const order of parsed) {
            if (order?.orderNumber) {
              g.__cozyServerOrders.set(order.orderNumber, order);
            }
          }
        }
      }
    } catch (err) {
      console.warn('Could not load persisted server orders from /tmp:', err);
    }
  }
  return g.__cozyServerOrders;
}

function persistOrders() {
  try {
    const map = getOrderMap();
    const list = Array.from(map.values()).slice(-500);
    fs.writeFileSync(STORE_FILE, JSON.stringify(list), 'utf8');
  } catch (err) {
    console.warn('Could not persist server orders to /tmp:', err);
  }
}

export function savePendingServerOrder(order: ServerOrder): ServerOrder {
  const map = getOrderMap();
  const existing = map.get(order.orderNumber);
  if (existing && existing.orderFinalized && existing.paymentStatus === 'paid') {
    return existing;
  }
  map.set(order.orderNumber, order);
  persistOrders();
  return order;
}

export function getServerOrder(orderNumber: string): ServerOrder | undefined {
  if (!orderNumber) return undefined;
  const map = getOrderMap();
  const direct = map.get(orderNumber);
  if (direct) return direct;
  const normalized = orderNumber.trim().toUpperCase();
  for (const order of map.values()) {
    if (order.orderNumber.toUpperCase() === normalized) {
      return order;
    }
  }
  return undefined;
}

export function getServerOrderByTxnId(txnId: string): ServerOrder | undefined {
  if (!txnId) return undefined;
  const map = getOrderMap();
  for (const order of map.values()) {
    if (order.txnId === txnId) {
      return order;
    }
  }
  return undefined;
}

export function finalizePaidOrder(identifier: string): {
  order: ServerOrder | undefined;
  shouldSendNotification: boolean;
} {
  const order = getServerOrder(identifier) || getServerOrderByTxnId(identifier);
  if (!order) {
    return { order: undefined, shouldSendNotification: false };
  }

  order.paymentStatus = 'paid';
  order.orderFinalized = true;
  if (!order.paidAt) {
    order.paidAt = new Date().toISOString();
  }

  // Atomic check-and-set before any async SMTP operation so emails fire exactly once
  const shouldSendNotification = !order.paidNotificationSent;
  if (shouldSendNotification) {
    order.paidNotificationSent = true;
  }

  getOrderMap().set(order.orderNumber, order);
  persistOrders();

  return { order, shouldSendNotification };
}

export const finalizeCryptoOrder = finalizePaidOrder;
