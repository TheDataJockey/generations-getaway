/**
 * Shared stay-feedback validation and summary helpers.
 * Used by the guest portal endpoint and the admin listing.
 */

export const STAY_FEEDBACK_COMMENT_MAX = 2000;

export const STAY_FEEDBACK_FIELDS = [
  'ease_rating',
  'experience_rating',
  'comfort_rating',
];

export function clipStayComment(value) {
  if (value == null) return null;
  const s = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return s ? s.slice(0, STAY_FEEDBACK_COMMENT_MAX) : null;
}

/** Integer 1–5, or null when the value is missing or out of range. */
export function parseStayRating(value) {
  if (typeof value === 'boolean' || value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < 1 || n > 5) return null;
  return n;
}

export function parseStayFeedbackInput(body = {}) {
  const ease_rating = parseStayRating(body.ease_rating);
  const experience_rating = parseStayRating(body.experience_rating);
  const comfort_rating = parseStayRating(body.comfort_rating);
  if (ease_rating == null || experience_rating == null || comfort_rating == null) {
    return { error: 'Please rate all three questions from 1 to 5 stars.' };
  }
  return {
    ease_rating,
    experience_rating,
    comfort_rating,
    comments: clipStayComment(body.comments),
  };
}

export function stayFeedbackAverage(row) {
  if (!row) return null;
  const values = STAY_FEEDBACK_FIELDS.map((key) => Number(row[key]));
  if (values.some((n) => !Number.isFinite(n))) return null;
  return Math.round((values.reduce((sum, n) => sum + n, 0) / values.length) * 10) / 10;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

export function summarizeStayFeedback(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const total = list.length;
  if (!total) {
    return {
      total: 0,
      ease_avg: null,
      experience_avg: null,
      comfort_avg: null,
      overall_avg: null,
    };
  }
  const sum = { ease_rating: 0, experience_rating: 0, comfort_rating: 0 };
  for (const row of list) {
    sum.ease_rating += Number(row.ease_rating) || 0;
    sum.experience_rating += Number(row.experience_rating) || 0;
    sum.comfort_rating += Number(row.comfort_rating) || 0;
  }
  const ease_avg = round1(sum.ease_rating / total);
  const experience_avg = round1(sum.experience_rating / total);
  const comfort_avg = round1(sum.comfort_rating / total);
  return {
    total,
    ease_avg,
    experience_avg,
    comfort_avg,
    overall_avg: round1((ease_avg + experience_avg + comfort_avg) / 3),
  };
}

export function stayFeedbackTableMissing(err) {
  const msg = `${err?.message || ''} ${err?.details || ''} ${err?.hint || ''}`;
  return err?.code === '42P01'
    || err?.code === 'PGRST205'
    || /stay_feedback/i.test(msg);
}

export const STAY_FEEDBACK_SETUP_MESSAGE =
  'Stay feedback starts after db/20261226220000_stay_feedback.sql is applied.';
