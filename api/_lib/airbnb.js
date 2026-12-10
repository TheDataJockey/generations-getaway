/**
 * Airbnb channel stays, and the shared inbox Kyle types when Airbnb
 * does not give him the guest's real address.
 *
 * A public inquiry can also store booking_source = 'airbnb' — that
 * only means "heard about us on Airbnb" and is still a direct stay
 * we collect for. A channel stay is different: Airbnb already collected
 * the money. Those are marked payment_status 'external', or they are
 * the older rows Kyle zeroed by hand (source airbnb, nothing owed,
 * nothing received, no Stripe link).
 */

// The placeholder rule lives in one shared file so the admin
// dashboard (browser) and the API use exactly the same check.
import {
  AIRBNB_PLACEHOLDER_DOMAINS,
  normalizeEmail,
  isPlaceholderGuestEmail,
} from '../../js/airbnb-placeholder.js';

export { AIRBNB_PLACEHOLDER_DOMAINS, normalizeEmail, isPlaceholderGuestEmail };

/** The original exact placeholder address. The check is wider; see js/airbnb-placeholder.js. */
export const AIRBNB_PLACEHOLDER_EMAIL = 'airbnb@generationsgetawayfl.com';

export function isAirbnbSource(source) {
  return String(source || '').trim().toLowerCase() === 'airbnb';
}

/** An address we may send a guest email to. Blank and the shared inbox are not. */
export function isDeliverableGuestEmail(email) {
  const e = normalizeEmail(email);
  if (!e || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return false;
  return !isPlaceholderGuestEmail(e);
}

/**
 * True when this reservation is an Airbnb-channel stay, not a direct
 * guest who merely heard about the house on Airbnb.
 */
export function isAirbnbChannelBooking(booking) {
  if (!booking) return false;
  if (booking.payment_status === 'external') return true;
  if (!isAirbnbSource(booking.booking_source)) return false;
  const owed = Number(booking.quoted_total ?? booking.total_amount ?? 0);
  const got  = Number(booking.amount_received || 0);
  return owed <= 0.009 && got <= 0.009 && !booking.stripe_payment_link_url;
}

/** Quote shape the Add Booking screen and the save path both use. */
export function airbnbZeroPricing(nights) {
  return {
    nights,
    calendar_subtotal: null,
    calendar_nightly:  null,
    nightly_rate:      0,
    subtotal:          0,
    discount:          0,
    net:               0,
    tax:               0,
    total:             0,
    tax_components:    [],
    discount_label:    null,
    below_minimum:     false,
    min_nights:        null,
    priced_from:       'airbnb',
    collected_by:      'airbnb',
  };
}

/**
 * Columns written on an Airbnb-channel booking. Every amount is zero,
 * nothing is due, and payment_status 'external' means Airbnb collected
 * it — not "unpaid", and not "paid to us".
 */
export function airbnbMoneyColumns() {
  return {
    nightly_rate:     0,
    quoted_subtotal:  0,
    quoted_discount:  0,
    quoted_tax:       0,
    quoted_total:     0,
    total_amount:     0,
    tax_breakdown:    [],
    deposit_amount:   0,
    balance_amount:   0,
    balance_due:      0,
    balance_due_date: null,
    payment_status:   'external',
    payment_method:   'airbnb',
    discount_code:    null,
  };
}

/**
 * Decide what to store for a guest email.
 * On an Airbnb-channel booking, a blank address or the shared inbox
 * is stored as null so guests are not merged and nothing is emailed.
 * Anywhere else, that inbox is rejected.
 *
 * @returns {{email: (string|null), omitted: boolean}|{error: string}}
 */
export function resolveGuestEmail(raw, { airbnbChannel = false } = {}) {
  const email = normalizeEmail(raw);
  if (!email || isPlaceholderGuestEmail(email)) {
    if (airbnbChannel) {
      return { email: null, omitted: true, placeholder: isPlaceholderGuestEmail(email) };
    }
    if (isPlaceholderGuestEmail(email)) {
      return {
        error: 'That address is a shared placeholder. Use the guest\'s own email, or leave email blank on an Airbnb booking.',
      };
    }
    return { error: 'A valid email is required.' };
  }
  if (!isDeliverableGuestEmail(email)) return { error: 'Enter a valid email address.' };
  return { email, omitted: false, placeholder: false };
}
