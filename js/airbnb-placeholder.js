/**
 * FILE: js/airbnb-placeholder.js
 * Shared Airbnb placeholder-email check — one rule for the browser
 * (admin/dashboard.html imports /js/airbnb-placeholder.js) and the
 * server (api/_lib/airbnb.js re-exports it).
 * ============================================================
 * Kyle enters a shared Airbnb inbox when Airbnb does not give him
 * the guest's real address. PR 9 only caught the exact address
 * airbnb@generationsgetawayfl.com, but the address he actually types
 * is airbnbguest@generationsgetwawayfl.com (note the misspelled
 * domain "getwaway").
 *
 * A placeholder is any address that, after trimming and lowercasing:
 *   - has a local part (before the @) that starts with "airbnb", AND
 *   - is at generationsgetawayfl.com or generationsgetwawayfl.com.
 *
 * A placeholder is never stored as a guest email, never emailed, and
 * never used to match or merge guests.
 */

export const AIRBNB_PLACEHOLDER_DOMAINS = Object.freeze([
  'generationsgetawayfl.com',
  'generationsgetwawayfl.com',
]);

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function isPlaceholderGuestEmail(email) {
  const e = normalizeEmail(email);
  const at = e.lastIndexOf('@');
  if (at <= 0 || at === e.length - 1) return false;
  const local  = e.slice(0, at);
  const domain = e.slice(at + 1);
  return local.startsWith('airbnb') && AIRBNB_PLACEHOLDER_DOMAINS.includes(domain);
}
