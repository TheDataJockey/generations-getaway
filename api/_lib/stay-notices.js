/**
 * Date-gated guest notices for a stay.
 *
 * Overlap uses the same inclusive date strings as bookings in this
 * repo: check_in_date / check_out_date as YYYY-MM-DD. A stay overlaps
 * a window when check-in is on or before the window end and check-out
 * is on or after the window start.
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

export function lasOlasBridgeNoticeHtml(booking) {
  const notice = lasOlasBridgeNoticeForStay(booking);
  if (!notice) return '';
  return `
    <div style="background:rgba(46,95,163,0.10);border-left:3px solid #5B8DD9;
                padding:14px 16px;margin:20px 0;border-radius:3px;">
      <p style="margin:0;font-size:14px;line-height:1.7;color:#A8C4E0;">${notice}</p>
    </div>`;
}
