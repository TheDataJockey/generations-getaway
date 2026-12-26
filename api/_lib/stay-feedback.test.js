import { test } from 'node:test';
import assert from 'node:assert/strict';
import stayFeedbackHandler from '../stay-feedback.js';
import {
  clipStayComment,
  parseStayFeedbackInput,
  parseStayRating,
  stayFeedbackAverage,
  stayFeedbackTableMissing,
  summarizeStayFeedback,
} from './stay-feedback.js';

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    end() { return this; },
  };
}

test('ratings must be whole numbers from 1 to 5', () => {
  assert.equal(parseStayRating(1), 1);
  assert.equal(parseStayRating('5'), 5);
  assert.equal(parseStayRating(3.0), 3);
  assert.equal(parseStayRating(0), null);
  assert.equal(parseStayRating(6), null);
  assert.equal(parseStayRating(2.5), null);
  assert.equal(parseStayRating(''), null);
  assert.equal(parseStayRating(true), null);
});

test('submit payload requires all three ratings and clips comments', () => {
  const ok = parseStayFeedbackInput({
    ease_rating: 4,
    experience_rating: '5',
    comfort_rating: 3,
    comments: '  Quiet street.  ',
  });
  assert.deepEqual(ok, {
    ease_rating: 4,
    experience_rating: 5,
    comfort_rating: 3,
    comments: 'Quiet street.',
  });

  const missing = parseStayFeedbackInput({ ease_rating: 5, experience_rating: 5 });
  assert.equal(missing.error, 'Please rate all three questions from 1 to 5 stars.');

  assert.equal(clipStayComment('   '), null);
  assert.equal(clipStayComment('a'.repeat(2100)).length, 2000);
});

test('averages are rounded to one decimal', () => {
  assert.equal(stayFeedbackAverage({
    ease_rating: 5, experience_rating: 4, comfort_rating: 4,
  }), 4.3);

  const summary = summarizeStayFeedback([
    { ease_rating: 5, experience_rating: 5, comfort_rating: 4 },
    { ease_rating: 3, experience_rating: 4, comfort_rating: 4 },
  ]);
  assert.equal(summary.total, 2);
  assert.equal(summary.ease_avg, 4);
  assert.equal(summary.experience_avg, 4.5);
  assert.equal(summary.comfort_avg, 4);
  assert.equal(summary.overall_avg, 4.2);

  assert.deepEqual(summarizeStayFeedback([]), {
    total: 0,
    ease_avg: null,
    experience_avg: null,
    comfort_avg: null,
    overall_avg: null,
  });
});

test('a missing stay_feedback table is recognized', () => {
  assert.equal(stayFeedbackTableMissing({ code: '42P01' }), true);
  assert.equal(stayFeedbackTableMissing({ code: 'PGRST205', message: 'Could not find the table' }), true);
  assert.equal(stayFeedbackTableMissing({ message: 'relation "stay_feedback" does not exist' }), true);
  assert.equal(stayFeedbackTableMissing({ message: 'permission denied' }), false);
});

test('guest stay-feedback rejects GET and a missing session before any database write', async () => {
  const getRes = mockRes();
  await stayFeedbackHandler({ method: 'GET', headers: {}, body: {} }, getRes);
  assert.equal(getRes.statusCode, 405);

  const postRes = mockRes();
  await stayFeedbackHandler({
    method: 'POST',
    headers: {},
    body: { action: 'submit', ease_rating: 5, experience_rating: 5, comfort_rating: 5 },
  }, postRes);
  assert.equal(postRes.statusCode, 401);
  assert.match(postRes.body.error, /session has expired/i);
});
