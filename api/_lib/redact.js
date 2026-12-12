/**
 * Remove guest contact and payment details before text is sent
 * to a model. First names and booking dates can stay. Dollar
 * amounts stay too: the ops assistant needs nightly rates, and
 * those are not a guest's card or bank details.
 */

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]\d{4}\b/g;
const CARD_RE = /\b(?:\d{4}[ -]?){3}\d{1,7}\b/g;

export function redactGuestPii(input) {
  if (input == null) return '';
  return String(input)
    .replace(EMAIL_RE, '[email removed]')
    .replace(PHONE_RE, '[phone removed]')
    .replace(CARD_RE, '[payment number removed]');
}
