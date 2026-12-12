import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANTHROPIC_MODEL_DEFAULT, ANTHROPIC_VERSION, anthropicModel } from './anthropic.js';

test('the default model is the current Sonnet id, overridable by env', () => {
  const saved = process.env.ANTHROPIC_MODEL;
  delete process.env.ANTHROPIC_MODEL;
  try {
    assert.equal(ANTHROPIC_MODEL_DEFAULT, 'claude-sonnet-5-5');
    assert.equal(anthropicModel(), 'claude-sonnet-5-5');
    process.env.ANTHROPIC_MODEL = 'claude-haiku-5-5';
    assert.equal(anthropicModel(), 'claude-haiku-5-5');
    assert.equal(ANTHROPIC_VERSION, '2026-10-21');
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_MODEL;
    else process.env.ANTHROPIC_MODEL = saved;
  }
});
