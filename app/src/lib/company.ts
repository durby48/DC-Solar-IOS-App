/** DC Solar KC company constants for branded documents. */

export const COMPANY_NAME = 'DC Solar KC';
export const COMPANY_LEGAL_NAME = 'DC Solar LLC';
export const COMPANY_WEBSITE = 'dcsolarkc.com';
export const COMPANY_PHONE = '(816) 274-2415';
export const COMPANY_EMAIL = 'devon@dcsolarkc.com';
export const COMPANY_LOCATION = 'Kansas City, MO';

/*
 * Links printed on documents (Devon, 2026-12-18): every invoice PDF carries
 * the Stripe pay-by-card link, the Google review link and the BBB profile;
 * every estimate PDF carries the review link and the BBB profile.
 */
/**
 * Stripe Payment Link where the customer enters the amount ("customers choose
 * what to pay"). Cards are for payments under $5,000. Null until Devon makes
 * that link: the first one used here (buy.stripe.com/6oUcN602…) was a fixed
 * $3,400 link and must never be printed. While null, invoices print no pay line.
 */
export const COMPANY_PAYMENT_LINK: string | null = null;
/** Google Business Profile "write a review" link. */
export const COMPANY_REVIEW_LINK = 'https://g.page/r/CRjAqEac_F9lEAE/review';
/** BBB Accredited Business profile (A+), business id 1000089123. */
export const COMPANY_BBB_LINK =
  'https://www.bbb.org/us/mo/lees-summit/profile/solar-installation/dc-solar-kc-0714-1000089123';
