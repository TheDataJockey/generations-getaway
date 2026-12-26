import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  averageScore,
  clipComment,
  parseRating,
  parseStayFeedbackInput,
  stayFeedbackTableMissing,
  summarizeStayFeedback,
} from './stay-feedback.js';

test('parseRating accepts integers 1 through 5 and rejects everything else', () => {
  assert.equal(parseRating(1), 1);
  assert.equal(parseRating('5'), 5);
  assert.equal(parseRating(0), null);
  assert.equal(parseRating(6), null);
  assert.equal(parseRating(3.5), null);
  assert.equal(parseRating(''), null);
  assert.equal(parseRating(null), null);
  assert.equal(parseRating(true), null);
});

test('parseStayFeedbackInput requires all three ratings and clips comments', () => {
  const ok = parseStayFeedbackInput({
    ease_rating: 4,
    experience_rating: '5',
    cleanliness_rating: 3,
    comments: '  Quiet street.  ',
  });
  assert.deepEqual(ok, {
    ease_rating: 4,
    experience_rating: 5,
    cleanliness_rating: 3,
    comments: 'Quiet street.',
  });

  const missing = parseStayFeedbackInput({ ease_rating: 5, experience_rating: 5 });
  assert.equal(missing.error, 'Please rate each question from 1 to 5 stars.');

  const blank = parseStayFeedbackInput({
    ease_rating: 2,
    experience_rating: 2,
    cleanliness_rating: 2,
    comments: '   ',
  });
  assert.equal(blank.comments, null);
});

test('clipComment strips control characters and caps length', () => {
  assert.equal(clipComment('hello\u0000world'), 'helloworld');
  assert.equal(clipComment('a'.repeat(2100)).length, 2000);
});

test('averageScore and summarizeStayFeedback round to one decimal', () => {
  assert.equal(averageScore({
    ease_rating: 5,
    experience_rating: 4,
    cleanliness_rating: 4,
  }), 4.3);

  const summary = summarizeStayFeedback([
    { ease_rating: 5, experience_rating: 5, cleanliness_rating: 5 },
    { ease_rating: 3, experience_rating: 4, cleanliness_rating: 4 },
  ]);
  assert.equal(summary.total_responses, 2);
  assert.equal(summary.avg_ease, 4);
  assert.equal(summary.avg_experience, 4.5);
  assert.equal(summary.avg_cleanliness, 4.5);
  assert.equal(summary.avg_overall, 4.3);
  assert.deepEqual(summarizeStayFeedback([]).total_responses, 0);
});

test('stayFeedbackTableMissing recognizes a missing relation', () => {
  assert.equal(stayFeedbackTableMissing({ code: '42P01', message: 'relation does not exist' }), true);
  assert.equal(stayFeedbackTableMissing({ code: 'PGRST205', message: 'Could not find the table' }), true);
  assert.equal(stayFeedbackTableMissing({ message: 'column stay_feedback.ease_rating does not exist' }), true);
  assert.equal(stayFeedbackTableMissing({ code: '42501', message: 'permission denied' }), false);
});
