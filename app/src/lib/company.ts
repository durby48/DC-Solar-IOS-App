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
 * what to pay"). Cards are for payments under $5,000. Set null to stop
 * printing the pay line. Devon gave this link 2026-12-18; the first one used
 * here (buy.stripe.com/6oUcN602…) was a fixed $3,400 link — never print it.
 */
export const COMPANY_PAYMENT_LINK: string | null = 'https://buy.stripe.com/14AfZig1P6qE36333qaZi01';
/** Google Business Profile "write a review" link. */
export const COMPANY_REVIEW_LINK = 'https://g.page/r/CRjAqEac_F9lEAE/review';
/** DC Solar KC Facebook page (page id 178419422029721, the one Meta lead forms use). */
export const COMPANY_FACEBOOK_LINK = 'https://www.facebook.com/178419422029721';
/** BBB Accredited Business profile (A+), business id 1000089123. */
export const COMPANY_BBB_LINK =
  'https://www.bbb.org/us/mo/lees-summit/profile/solar-installation/dc-solar-kc-0714-1000089123';
