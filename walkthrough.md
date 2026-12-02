# Security Summary

**Reviewed Files**: 11  
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Paystack Channel / Currency Handling | `lib/paystack.ts` | 124–198 | Card initialization forced `channels: ['card']` and did not retry on `"No active channel"` responses, causing `POST /api/payments/paystack/initialize` to fail with HTTP 400 when `GBP` or `USD` was unsupported on the merchant's live Paystack account. | High | Fixed | Removed the hardcoded `channels: ['card']` restriction (unless `PAYSTACK_CHANNELS` is explicitly configured) and added `"no active channel"` to the currency fallback list (`GBP` → `USD` → `NGN` → `GHS` → `KES` → `ZAR`). Note: Ensure the **Cards** payment channel is enabled in your Paystack Dashboard under Preferences → Payment Channels. |
| Server-Side Price & Total Enforcement | `app/api/payments/paystack/initialize/route.ts` | 48–102 | Checkout initialization trusted the client-supplied `amount`, `subtotal`, `discount`, and `shippingCost` values directly instead of recalculating from the store catalog. | High | Fixed | Recalculates item subtotals directly from `PRODUCTS`, caps eligible discounts (`COZY-CHRISTMAS` 10% for orders ≥ £200), computes shipping rates server-side, and stores `expectedAmountSubunit` and `chargedCurrency` for post-payment verification. |
| Unpaid Card Email Guard & Input Validation | `app/api/checkout/route.ts` | 20–50 | `/api/checkout` only deferred email notifications for crypto orders (not card/Paystack orders) and lacked validation on `customerInfo.email` and `cart`. | Medium | Fixed | Added email and non-empty cart validation (HTTP 400 on invalid input) and extended the deferred-email safeguard to block unpaid `paystack_card` / `card` requests unless `paymentStatus === 'paid'`. |
| Email Header & HTML Sanitization | `lib/order-emails.ts`, `app/api/checkout/route.ts`, `app/api/contact/route.ts` | 15–17, 102–114, 49–58 | Customer-supplied names, emails, subjects, and order IDs could include newline characters in SMTP `replyTo`/`subject` headers or unescaped HTML in contact emails. | Medium | Fixed | Added `sanitizeEmailHeader` to strip CR/LF characters from SMTP headers and applied `escapeHtml` across all HTML email fields. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Paystack Key Isolation | `lib/paystack.ts` | `PAYSTACK_SECRET_KEY` is read strictly on the server via `process.env` and never returned to the browser or committed in code; `pk_`/`sk_` mode parity (live vs. test) is enforced. |
| Payment Amount & Currency Verification | `app/api/payments/paystack/verify/route.ts`, `app/api/payments/paystack/webhook/route.ts` | Both verification and webhook endpoints re-verify `status === 'success'` against Paystack's API and check `amountSubunit >= expectedAmountSubunit` and matching `chargedCurrency`. |
| Webhook Authenticity | `app/api/payments/paystack/webhook/route.ts`, `app/api/payments/payerurl/webhook/route.ts` | Paystack webhooks verify `x-paystack-signature` using HMAC-SHA512 with `crypto.timingSafeEqual`; PayerURL webhooks verify HMAC-SHA256 with `crypto.timingSafeEqual`. |
| Duplicate Email Prevention | `lib/server-orders.ts` | `finalizePaidOrder` atomically checks and sets `paidNotificationSent` before sending Zoho SMTP confirmation emails so parallel verify and webhook calls never double-send. |

---

## PoC Verification

### 1. Paystack Card Initialization Channel & Currency Fallback
#### Summary
| Field | Value |
|---|---|
| Issue Type | Payment Initialization Failure (`No active channel to process transaction`) |
| Impact | High |
| Affected File | `lib/paystack.ts:124-198` |
| Test Scenario | `POST /api/payments/paystack/initialize` with a valid £69.99 Heated Robe cart against the configured live Paystack keys |

#### How It Was Fixed
Removed the forced `channels: ['card']` restriction and updated `isCurrencyOrChannelUnsupportedError()` in `lib/paystack.ts` to treat `"no active channel"` responses as retryable across supported settlement currencies (`GBP` → `USD` → `NGN`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/payments/paystack/initialize` validates products and calls `initializePaystackTransaction` | Enters currency/channel loop |
| 2 | `GBP` returns `403 Currency not supported by merchant`; `USD` returns `400 No active channel` | Both caught by `isCurrencyOrChannelUnsupportedError` and loop advances |
| 3 | `NGN` initializes without forced channel restriction | Paystack returns `200 Authorization URL created` with `access_code` and `authorization_url` |

#### Conclusion
**Fix Verified** - Paystack card checkout initialization succeeds and returns a valid checkout session (`authorizationUrl`, `accessCode`, `publicKey`, and `reference`).

---

### 2. Server-Side Order Total Integrity
#### Summary
| Field | Value |
|---|---|
| Issue Type | Client-Supplied Price / Amount Tampering |
| Impact | High |
| Affected File | `app/api/payments/paystack/initialize/route.ts:48-102` |
| Test Scenario | Submitting `amount: 0.01` with `items: [{ productId: "prod-cozy-co-robe", quantity: 1 }]` (£69.99) |

#### How It Was Fixed
`POST /api/payments/paystack/initialize` ignores client-supplied `amount` and recalculates `authoritativeSubtotal`, capped `authoritativeDiscount`, `authoritativeShippingCost`, and `totalGbp` from `PRODUCTS` and `DEFAULT_STORE_CONFIG`, persisting `expectedAmountSubunit` for verification.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Tampered request arrives at `POST /api/payments/paystack/initialize` | Server ignores client `amount: 0.01` |
| 2 | Product lookup at `initialize/route.ts:67-70` resolves catalog price £69.99 + £9.99 shipping | Authoritative total set to £79.98 |
| 3 | Paystack session initialized and saved with `expectedAmountSubunit` for £79.98 | **Handled Safely** |

#### Conclusion
**Fix Verified** - Checkout callers cannot reduce the charged or verified Paystack total below the catalog price.

---

### 3. Unpaid Card Email Guard & Webhook Signature Rejection
#### Summary
| Field | Value |
|---|---|
| Issue Type | Premature Order Email Dispatch / Forged Webhook Request |
| Impact | Medium |
| Affected File | `app/api/checkout/route.ts:34-50`, `app/api/payments/paystack/webhook/route.ts:10` |
| Test Scenario | `POST /api/checkout` with `paymentMethod: { type: "paystack_card" }` and unpaid status; `POST /api/payments/paystack/webhook` with forged signature `deadbeef` |

#### How It Was Fixed
Extended `/api/checkout` deferral checks to `paystack_card`/`card` when `paymentStatus !== 'paid'`, and enforced HMAC-SHA512 `timingSafeEqual` verification on `/api/payments/paystack/webhook`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unpaid `paystack_card` payload hits `/api/checkout/route.ts:44` | Returns `emailSkipped: true` without invoking Zoho SMTP |
| 2 | Forged webhook hits `/api/payments/paystack/webhook/route.ts:10` | `verifyPaystackWebhookSignature` fails and returns HTTP `401` |
| 3 | Order remains unfinalized and no emails fire | **Handled Safely** |

#### Conclusion
**Fix Verified** - Order confirmation emails are strictly gated behind server-verified Paystack payment or valid HMAC-SHA512 webhooks.
