/**
 * Remove guest contact and payment details before text is sent
 * to a model, emailed to the owner, or stored on a new chat row.
 * First names and booking dates can stay. Dollar amounts stay too:
 * the ops assistant needs nightly rates, and those are not a card.
 */

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

// 10-digit numbers, a leading 1 or +1 (with or without a separator),
// and 11 bare digits that start with 1. The leading 1 is part of the
// match, so "1-716-555-0145" does not leave the "1-" behind.
const PHONE_RE = /(?<!\d)(?:\+1[\s.-]?|1[\s.-])?(?:\(\d{3}\)[\s.-]?|\d{3}[\s.-]?)\d{3}[\s.-]?\d{4}(?!\d)|(?<!\d)1\d{10}(?!\d)/g;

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

// 13–19 digits. Spaces, dashes, or dots may separate them, which covers
// "4242 4242 4242 4242" and "4111.1111.1111.1111". Only a number that
// passes Luhn is treated as a card, so a date, a price, a door code,
// or a random digit run stays.
function redactPaymentNumbers(text) {
  return text.replace(/(?<!\d)\d(?:[ .\-]?\d){12,18}(?!\d)/g, (match) => {
    const digits = match.replace(/[ .\-]/g, '');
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
