# Security Summary

**Reviewed Files**: 9  
**Issues Resolved**: 5

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Return-URL `{checkout_id}` Resolution & Verification JSON Safety | `components/CheckoutForm.tsx`, `app/api/payments/bach/verify/route.ts` | 51–54, 146–215, 391–406; `verify/route.ts:13–47` | Bachs stores `success_url` literally with `session_id={checkout_id}`; if `{checkout_id}` is not substituted on redirect, `verifyBachPayment("{checkout_id}")` rejected `{}` and failed to confirm a paid customer, and `/api/payments/bach/verify` lacked safe text-to-JSON parsing on the client. | High | Fixed | Saved `checkoutId` inside `pending_bach_order` before redirect, ignored literal `{checkout_id}` template placeholders, resolved `checkoutId` from `order_ref` server-side fallback, and added safe `.text()` + `JSON.parse` handling in `CheckoutForm.tsx`. |
| Cross-Order Replay & Unvalidated Fallback Reconstruction | `app/api/payments/bach/verify/route.ts` | 48–178 | When `/tmp` order state was absent after a restart, verification reconstructed the order from client-supplied `orderData` without validating catalog prices, currency match, or `verification.reference === orderData.id`, allowing a paid lower-amount session to be substituted. | High | Fixed | Enforced `reference_mismatch` and `currency_mismatch` checks, and updated fallback reconstruction to recalculate subtotal/discount/shipping from `PRODUCTS` and verify paid USD coverage against `getGbpToUsdRate()`. |
| Payment Status State Strictness | `lib/bach-payments.ts` | 228–256 | `verifyBachPayment` checked `paidStatuses.has(status)` independently of `payment_status` and `charge.status`, and fell back to `params.reference` if `checkout_id` were absent. | Medium | Fixed | Explicitly rejected `failed`, `canceled`, `expired`, `underpaid`, `refunded`, `requires_payment_method`, `requires_action`, and `processing` statuses; required `session.checkout_id` on session creation; and preferred `charge.amount_paid` when checking paid amounts. |
| Non-Numeric Discount & Paid-Reference Guard | `app/api/payments/bach/create-session/route.ts` | 94–130 | Non-numeric `discount` payloads coerced to `NaN` (breaking total calculation), and already-paid order references were not blocked from re-initialization. | Low | Fixed | Coerced invalid/non-finite discounts to `0` and returned HTTP `409` if the submitted order reference is already finalized and paid. |
| Missing Bachs Webhook Handler | `app/api/payments/bach/webhook/route.ts`, `.env.example` | New file | Only return-URL verification existed for card payments, with no server-to-server webhook endpoint configured for asynchronous `checkout.completed` or `collection.succeeded` confirmations. | Medium | Fixed | Added `/api/payments/bach/webhook` verifying `X-Bachs-Signature` and `X-Bachs-Timestamp` via `bachs.webhooks.constructEvent`, re-verifying session state via Bachs API, and finalizing orders idempotently. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Bachs API Key Isolation | `lib/bach-payments.ts`, `.env.example` | `BACHS_API_KEY` / `BACH_SECRET_KEY` and `BACHS_WEBHOOK_SECRET` are read strictly on the server via `process.env`, never exposed to browser bundles or logged. |
| Server-Side Catalog Price Enforcement | `app/api/payments/bach/create-session/route.ts` | Client-supplied `amount`, `subtotal`, and `shippingCost` are ignored; totals are computed exclusively from `PRODUCTS` and `DEFAULT_STORE_CONFIG`, converted to USD via cached FX rate with `"currency": "USD"` included inside `pricing`. |
| Unpaid Card & Crypto Email Deferral | `app/api/checkout/route.ts`, `lib/server-orders.ts`, `lib/order-emails.ts` | `/api/checkout` skips SMTP dispatch for `bach_card`, `card`, and `crypto` unless `paymentStatus === 'paid'`; `finalizePaidOrder` atomically checks and sets `paidNotificationSent` before sending Zoho confirmation emails; SMTP headers and HTML values pass through `sanitizeEmailHeader` and `escapeHtml`. |
| Checkout Redirect Protocol Validation | `components/CheckoutForm.tsx` | Verifies `new URL(sessionData.checkoutUrl).protocol === 'https:'` prior to setting `window.location.href`. |

---

## PoC Verification

### 1. Live Bachs Card Session Creation & Open Session Guard
#### Summary
| Field | Value |
|---|---|
| Issue Type | Gateway Connectivity & Payment Verification Gate |
| Impact | High |
| Affected File | `lib/bach-payments.ts`, `app/api/payments/bach/create-session/route.ts`, `app/api/payments/bach/verify/route.ts` |
| Test Scenario | Creating a live card checkout session for £69.99 (`prod-cozy-co-robe`) and attempting to verify it prior to customer payment |

#### How It Was Fixed
Verified `BACHS_API_KEY` authentication against `https://api.bachs.io/v1/checkout-sessions` with `pricing: { pricing_type: 'fixed', amount, currency: 'USD' }`, `billing_currency: 'USD'`, and `allowed_payment_method_types: ['card']`, and hardened `verifyBachPayment` to fail closed on `requires_payment_method` and other unpaid states.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/payments/bach/create-session` validates product catalog price (£69.99 + £9.99 shipping) and calls `createBachCheckoutSession` | Bachs API returns HTTP `200` with `checkout_id` (`chk_...`) and `https://checkout.bachs.io/c/...` |
| 2 | `POST /api/payments/bach/verify` queries `bachs.checkoutSessions.get(checkoutId)` while session is `open` / `requires_payment_method` | `rejectedStatuses.has('requires_payment_method')` ensures `verified: false` |
| 3 | Verify route returns HTTP `402` without finalizing order or calling Zoho SMTP | **Handled Safely** |

#### Conclusion
**Fix Verified** - Live Bachs API credentials and USD checkout session initialization succeed, while unpaid sessions strictly fail closed at HTTP `402`.

---

### 2. Return-URL `{checkout_id}` Placeholder & Cross-Order Replay Defense
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unreplaced Redirect Parameter & Order Reference Substitution |
| Impact | High |
| Affected File | `components/CheckoutForm.tsx:51-54`, `app/api/payments/bach/verify/route.ts:27-99` |
| Test Scenario | Submitting `checkoutId: "{checkout_id}"` with `orderRef` from a created session, and attempting to verify a session created for `CCR-A` against `orderData.id: "CCR-B"` |

#### How It Was Fixed
`CheckoutForm.tsx` strips `{...}` placeholder strings and retains `txnId` in `pending_bach_order`; `/api/payments/bach/verify` resolves `txnId` server-side via `orderRef`, blocks `verification.reference !== cleanOrderRef` (`reference_mismatch`), and validates fallback `orderData.items` against `PRODUCTS`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Return URL arrives with literal `session_id={checkout_id}&order_ref=CCR-...` | `sanitizeCheckoutId` discards `"{checkout_id}"` and resolves `txnId` (`chk_...`) via `getServerOrder(cleanOrderRef)` |
| 2 | Tampered verify request supplies `orderRef: "CCR-OTHER"` different from session's `reference` | Returns HTTP `400` (`reference_mismatch` / `402` prior to payment) |
| 3 | Server-restart fallback receives tampered `orderData` items or total | Totals are recomputed from `PRODUCTS` and validated against paid USD amount |

#### Conclusion
**Fix Verified** - Unreplaced `{checkout_id}` query values recover cleanly using `order_ref` and `pending_bach_order`, while mismatched order references and tampered totals are rejected.

---

### 3. Bachs Webhook Signature Enforcement & Zoho Email Deferral
#### Summary
| Field | Value |
|---|---|
| Issue Type | Forged Webhook Rejection & Premature Email Prevention |
| Impact | Medium |
| Affected File | `app/api/payments/bach/webhook/route.ts`, `app/api/checkout/route.ts:38-55` |
| Test Scenario | Sending an unsigned/forged `POST /api/payments/bach/webhook` request and an unpaid `bach_card` payload to `POST /api/checkout` |

#### How It Was Fixed
Added `/api/payments/bach/webhook` using `bachs.webhooks.constructEvent` (HMAC-SHA256 `X-Bachs-Signature` + `X-Bachs-Timestamp` with 300s tolerance) and retained the deferred email guard in `/api/checkout` for all `bach_card` / `card` / `crypto` orders with `paymentStatus !== 'paid'`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Forged payload hits `POST /api/payments/bach/webhook` | Rejects cleanly (HTTP `401` when `BACHS_WEBHOOK_SECRET` is configured, or `503` fail-closed when unset) |
| 2 | Unpaid `bach_card` request hits `POST /api/checkout` | Returns `emailSkipped: true` without invoking Zoho SMTP |

#### Conclusion
**Fix Verified** - Forged webhooks and unpaid card checkout requests cannot finalize orders or trigger Zoho confirmation emails.
