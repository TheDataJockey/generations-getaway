/**
 * Date-gated guest travel notices.
 *
 * Shared by pre-arrival emails (via api/_lib/stay-notices.js) and the
 * guest portal. Overlap uses inclusive YYYY-MM-DD stay dates:
 * check-in on or before the window end, and check-out on or after
 * the window start.
 */

export const LAS_OLAS_BRIDGE_WINDOW_START = '2027-01-10';
export const LAS_OLAS_BRIDGE_WINDOW_END = '2027-02-25';

export const LAS_OLAS_BRIDGE_NOTICE =
  'Heads up on getting to the beach during your stay: the Las Olas Bridge will be closed overnight, Sunday through Thursday, 8 PM to 6 AM, from January 10 through February 25. It is open during the day. If you are coming back from the beach at night, take Sunrise Boulevard to the north or the 17th Street Causeway to the south. Plan a few extra minutes for the detour.';

function isoDate(value) {
  if (value == null || value === '') return '';
  const s = String(value).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/**
 * Inclusive overlap: stayStart <= windowEnd && stayEnd >= windowStart.
 */
export function stayOverlapsDateWindow(checkIn, checkOut, windowStart, windowEnd) {
  const start = isoDate(checkIn);
  const end = isoDate(checkOut);
  const from = isoDate(windowStart);
  const to = isoDate(windowEnd);
  if (!start || !end || !from || !to) return false;
  return start <= to && end >= from;
}

export function stayDatesFromBooking(booking = {}) {
  return {
    checkIn: booking.check_in_date || booking.check_in || '',
    checkOut: booking.check_out_date || booking.check_out || '',
  };
}

export function stayOverlapsLasOlasBridgeClosure(bookingOrCheckIn, checkOut) {
  if (bookingOrCheckIn && typeof bookingOrCheckIn === 'object') {
    const { checkIn, checkOut: out } = stayDatesFromBooking(bookingOrCheckIn);
    return stayOverlapsDateWindow(
      checkIn,
      out,
      LAS_OLAS_BRIDGE_WINDOW_START,
      LAS_OLAS_BRIDGE_WINDOW_END,
    );
  }
  return stayOverlapsDateWindow(
    bookingOrCheckIn,
    checkOut,
    LAS_OLAS_BRIDGE_WINDOW_START,
    LAS_OLAS_BRIDGE_WINDOW_END,
  );
}

export function lasOlasBridgeNoticeForStay(booking) {
  return stayOverlapsLasOlasBridgeClosure(booking) ? LAS_OLAS_BRIDGE_NOTICE : '';
}

/**
 * Show or hide the guest-portal travel notice for this stay.
 * Returns whether the notice is visible and the text that was applied.
 */
export function applyPortalTravelNotice(guest, root = globalThis.document) {
  const banner = root?.getElementById?.('travelNotice');
  const textEl = root?.getElementById?.('travelNoticeText') || banner;
  const text = lasOlasBridgeNoticeForStay(guest || {});
  if (!banner) return { visible: Boolean(text), text };

  if (text) {
    banner.hidden = false;
    if (textEl) textEl.textContent = text;
    return { visible: true, text };
  }

  banner.hidden = true;
  if (textEl) textEl.textContent = '';
  return { visible: false, text: '' };
}
