/**
 * FILE: api/_lib/stay-confirmation.js
 * Builds the "Your stay is confirmed" email that an admin sends from
 * Add Booking (checkbox) or from an existing booking (Send / Resend
 * confirmation button). Pure: no database, no network, so it can be
 * unit-tested without sending anything.
 * ============================================================
 * WHY A NEW TEMPLATE:
 *   The existing "Booking confirmation" (sendBookingConfirmation) is
 *   the INQUIRY acknowledgement — "We've received your booking
 *   inquiry and will be in touch". A booking Kyle adds by hand is
 *   already confirmed, so that wording would be wrong. The "Booking
 *   Approved" and "Returning guest" templates use the right tone and
 *   layout, so this one copies their structure, styles and sender
 *   (FROM_BOOKINGS) and adds the reservation number, the total, what
 *   is still owed, and how to sign in to the guest portal.
 *
 * WHAT IS NEVER IN IT:
 *   - The admin-only customer number (GG-C-…). Only the reservation
 *     number (GG-RES-…) goes to the guest.
 *   - Any PIN. No existing guest email prints the portal PIN
 *     (guests.pin_code); the welcome email prints the door code, which
 *     is a different thing. So this email only says how to sign in.
 *   - A Stripe link, unless the booking already has one stored.
 */

import { isAirbnbChannelBooking } from './airbnb.js';

export const PORTAL_URL = 'https://www.generationsgetawayfl.com/guest-portal';

const PROPERTY_NAME    = 'Generations Getaway LLC';
const PROPERTY_ADDRESS = '647 NE 16th Terrace, Fort Lauderdale, FL 33304';
const KYLE_EMAIL       = 'kyle@generationsgetawayfl.com';

export function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function money(n) {
  return '$' + Number(n || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  try {
    return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
    });
  } catch { return dateStr; }
}

const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

/**
 * What the guest owes, worked out the same way the booking modal's
 * Payment Status block does it: quoted total + extra charges − received.
 */
export function paymentSummary(booking) {
  if (isAirbnbChannelBooking(booking)) return { kind: 'airbnb' };

  const stay     = Number(booking.quoted_total ?? booking.total_amount ?? 0);
  const extras   = Number(booking.extra_charges || 0);
  const total    = round2(stay + extras);
  const received = round2(booking.amount_received || 0);
  const due      = Math.max(0, round2(total - received));
  const link     = booking.stripe_payment_link_url || null;

  if (total <= 0.009) return { kind: 'complimentary', total, received, due, link };
  if (due <= 0.009)   return { kind: 'paid', total, received, due, link };

  const deposit = Number(booking.deposit_amount || 0);
  const depositOutstanding = deposit > 0.009 && received + 0.009 < deposit
    ? round2(deposit - received) : 0;

  return {
    kind: 'due', total, received, due, link,
    deposit_outstanding: depositOutstanding,
    balance_due_date: booking.balance_due_date || null,
  };
}

function paymentHtml(p) {
  if (p.kind === 'airbnb') {
    return `<p>Payment for this stay was collected by Airbnb. Nothing further is due to us.</p>`;
  }
  if (p.kind === 'complimentary') {
    return `<p>No payment is required for this stay.</p>`;
  }
  if (p.kind === 'paid') {
    return `<p>Your stay is paid in full. No further payment is needed.</p>`;
  }
  const how = p.link
    ? `<div style="text-align:center;margin:22px 0;">
         <a href="${escapeHtml(p.link)}" class="btn">Pay ${money(p.due)} Securely</a>
       </div>
       <p style="font-size:13px;color:#7A90AE;">
         Payment is processed by Stripe. We never see or store your card details.
         If the button doesn't work, copy this link into your browser:<br/>
         <span style="word-break:break-all;">${escapeHtml(p.link)}</span>
       </p>`
    : `<p><strong>How to pay:</strong> we'll send you a separate secure payment
         request by email with a Stripe payment link. Payment is processed by
         Stripe, and we never see or store your card details.</p>`;

  const depositLine = p.deposit_outstanding > 0
    ? `<p>A deposit of <strong>${money(p.deposit_outstanding)}</strong> secures your dates.
         The remaining balance${p.balance_due_date ? ` is due by <strong>${formatDate(p.balance_due_date)}</strong>` : ' is due before arrival'}.</p>`
    : '';

  return `<p><strong>Amount due: ${money(p.due)}</strong>${
      p.received > 0 ? ` (${money(p.received)} received so far)` : ''
    }.</p>${depositLine}${how}`;
}

function paymentText(p) {
  if (p.kind === 'airbnb') return 'Payment for this stay was collected by Airbnb. Nothing further is due to us.';
  if (p.kind === 'complimentary') return 'No payment is required for this stay.';
  if (p.kind === 'paid') return 'Your stay is paid in full. No further payment is needed.';
  let s = `Amount due: ${money(p.due)}${p.received > 0 ? ` (${money(p.received)} received so far)` : ''}.`;
  if (p.deposit_outstanding > 0) {
    s += ` A deposit of ${money(p.deposit_outstanding)} secures your dates.`
      + (p.balance_due_date ? ` The remaining balance is due by ${formatDate(p.balance_due_date)}.` : '');
  }
  s += p.link
    ? ` Pay securely here: ${p.link}`
    : ` We'll send you a separate secure payment request by email with a Stripe payment link.`;
  return s;
}

/**
 * @param {{guest:object, booking:object, emailStyles:string}} args
 * @returns {{subject:string, html:string, text:string, payment:object}}
 */
export function buildStayConfirmation({ guest, booking, emailStyles }) {
  const reservation = booking.confirmation_id || booking.request_id || '';
  const subject = `Your stay is confirmed${reservation ? ` \u2014 ${reservation}` : ''} \u2014 ${PROPERTY_NAME}`;
  const p = paymentSummary(booking);
  const first = escapeHtml(guest?.first_name || 'there');
  const guests = booking.num_guests || 1;

  const totalCell = p.kind === 'airbnb'
    ? 'Paid through Airbnb'
    : p.kind === 'complimentary' ? 'Complimentary' : money(p.total);

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Your Stay Is Confirmed</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <div class="greeting">You're all set, <em>${first}</em>.</div>
    <p>Your stay at ${PROPERTY_NAME} is confirmed. Here are the details:</p>
    <div class="info-card">
      <table class="info">
        ${reservation ? `<tr><td class="label">Reservation</td><td class="value"><strong>${escapeHtml(reservation)}</strong></td></tr>` : ''}
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)} after 4:00 PM</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)} by 11:00 AM</td></tr>
        <tr><td class="label">Guests</td><td class="value">${guests}</td></tr>
        <tr><td class="label">Total</td><td class="value">${totalCell}</td></tr>
      </table>
    </div>
    ${paymentHtml(p)}

    <hr class="divider"/>

    <p><span class="highlight">Your Guest Portal.</span> Sign in with your
       <strong>last name</strong> and your <strong>4-digit PIN</strong>. The portal
       has your reservation details, arrival information, and a direct chat with us.</p>
    <div style="text-align:center;margin:24px 0;">
      <a href="${PORTAL_URL}" class="btn">Open My Guest Portal</a>
    </div>
    <p style="font-size:13px;color:#7A90AE;">
      Portal: <a href="${PORTAL_URL}" style="color:#5B8DD9;">${PORTAL_URL}</a><br/>
      Don't have your PIN, or forgotten it? Reply to this email and we'll help.
    </p>

    <hr class="divider"/>
    <p>Address: ${PROPERTY_ADDRESS}</p>
    <p style="font-size:13px;">Questions? Reply to this email or reach us at <a href="mailto:${KYLE_EMAIL}" style="color:#5B8DD9;">${KYLE_EMAIL}</a></p>
  </div>
  <div class="footer">
    <p>${PROPERTY_NAME} &nbsp;&middot;&nbsp; ${PROPERTY_ADDRESS}</p>
  </div>
</div></body></html>`;

  const text = `You're all set, ${guest?.first_name || 'there'}. Your stay at ${PROPERTY_NAME} is confirmed.\n`
    + (reservation ? `Reservation: ${reservation}\n` : '')
    + `Check-in: ${formatDate(booking.check_in_date)} after 4 PM\n`
    + `Check-out: ${formatDate(booking.check_out_date)} by 11 AM\n`
    + `Guests: ${guests}\n`
    + `Total: ${p.kind === 'airbnb' ? 'Paid through Airbnb' : p.kind === 'complimentary' ? 'Complimentary' : money(p.total)}\n\n`
    + paymentText(p) + '\n\n'
    + `Your Guest Portal: ${PORTAL_URL}\n`
    + `Sign in with your last name and your 4-digit PIN. `
    + `Don't have your PIN, or forgotten it? Reply to this email and we'll help.`;

  return { subject, html, text, payment: p };
}
