/**
 * Shared stay-feedback validation and scoring.
 * Used by the guest submit endpoint and the admin listing.
 */

export const COMMENT_MAX = 2000;

export const RATING_FIELDS = [
  'ease_rating',
  'experience_rating',
  'cleanliness_rating',
];

export function clipComment(value) {
  if (value == null) return null;
  const s = String(value).replace(/[\u0000-\u001F\u007F]/g, '').trim();
  return s ? s.slice(0, COMMENT_MAX) : null;
}

/** Integer 1–5, or null when the value is missing or out of range. */
export function parseRating(value) {
  if (typeof value === 'boolean' || value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < 1 || n > 5) return null;
  return n;
}

export function parseStayFeedbackInput(body = {}) {
  const ease_rating = parseRating(body.ease_rating);
  const experience_rating = parseRating(body.experience_rating);
  const cleanliness_rating = parseRating(body.cleanliness_rating);
  if (ease_rating == null || experience_rating == null || cleanliness_rating == null) {
    return { error: 'Please rate each question from 1 to 5 stars.' };
  }
  return {
    ease_rating,
    experience_rating,
    cleanliness_rating,
    comments: clipComment(body.comments),
  };
}

export function averageScore(row) {
  if (!row) return null;
  const values = RATING_FIELDS.map((key) => Number(row[key]));
  if (values.some((n) => !Number.isFinite(n))) return null;
  return Math.round((values.reduce((sum, n) => sum + n, 0) / values.length) * 10) / 10;
}

export function summarizeStayFeedback(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const total = list.length;
  const empty = {
    total_responses: 0,
    avg_ease: null,
    avg_experience: null,
    avg_cleanliness: null,
    avg_overall: null,
  };
  if (!total) return empty;

  const sum = { ease: 0, experience: 0, cleanliness: 0 };
  for (const row of list) {
    sum.ease += Number(row.ease_rating) || 0;
    sum.experience += Number(row.experience_rating) || 0;
    sum.cleanliness += Number(row.cleanliness_rating) || 0;
  }
  const avg = (n) => Math.round((n / total) * 10) / 10;
  return {
    total_responses: total,
    avg_ease: avg(sum.ease),
    avg_experience: avg(sum.experience),
    avg_cleanliness: avg(sum.cleanliness),
    avg_overall: avg((sum.ease + sum.experience + sum.cleanliness) / 3),
  };
}

export function stayFeedbackTableMissing(error) {
  if (!error) return false;
  const msg = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`;
  return error.code === '42P01'
    || error.code === 'PGRST205'
    || /stay_feedback/i.test(msg);
}

export const STAY_FEEDBACK_SETUP_MESSAGE =
  'Stay feedback starts after db/20261226220000_stay_feedback.sql is applied in Supabase.';
