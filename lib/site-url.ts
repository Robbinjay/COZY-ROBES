// lib/site-url.ts
// Authoritative canonical URL for CozyCorobes UK production store.
// Matches the verified Google Search Console property: https://www.cozyrobe.co.uk/

export const PRODUCTION_SITE_URL = 'https://www.cozyrobe.co.uk';

export function getSiteUrl(): string {
  // Allow explicit custom override if provided and not an internal cloudrun/dev url
  const custom = process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL;
  if (custom && !custom.includes('localhost') && !custom.includes('run.app')) {
    return custom.replace(/\/+$/, '');
  }
  return PRODUCTION_SITE_URL;
}

export const SITE_URL = getSiteUrl();
