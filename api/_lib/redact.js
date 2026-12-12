/**
 * Remove guest contact and payment details before text is sent
 * to a model, emailed to the owner, or stored on a new chat row.
 * First names and booking dates can stay. Dollar amounts stay too:
 * the ops assistant needs nightly rates, and those are not a card.
 */

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

// Exactly 10 digits, or +1 and those 10. Spaces, dots, dashes, and
// parentheses may separate the groups. A following digit keeps a
// longer number out of this pattern so a card can be checked whole.
const PHONE_RE = /(?<!\d)(?:\+1[\s.-]?)?(?:\(\d{3}\)[\s.-]?|\d{3}[\s.-]?)\d{3}[\s.-]?\d{4}(?!\d)/g;

function luhnOk(digits) {
  let sum = 0;
  let doubleIt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (doubleIt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    doubleIt = !doubleIt;
  }
  return sum % 10 === 0;
}

// 13–19 digits, spaces or dashes allowed between them. Only a number
// that passes Luhn is treated as a card, so a random digit run stays.
function redactPaymentNumbers(text) {
  return text.replace(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, (match) => {
    const digits = match.replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19 || !luhnOk(digits)) return match;
    return '[payment number removed]';
  });
}

export function redactGuestPii(input) {
  if (input == null) return '';
  // Cards first, so a spaced card is not partly read as a phone number.
  const withoutCards = redactPaymentNumbers(String(input).replace(EMAIL_RE, '[email removed]'));
  return withoutCards.replace(PHONE_RE, '[phone removed]');
}
