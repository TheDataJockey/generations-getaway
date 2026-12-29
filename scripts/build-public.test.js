import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'dist');

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, files);
    else files.push(relative(OUT, full).replaceAll('\\', '/'));
  }
  return files;
}

test('public build copies guest pages and omits internal files', () => {
  execFileSync(process.execPath, [join(ROOT, 'scripts/build-public.mjs')], {
    cwd: ROOT,
    stdio: 'pipe',
  });

  for (const rel of [
    'index.html',
    'booking.html',
    'events.html',
    'recommendations.html',
    'privacy.html',
    'welcome.html',
    'activate.html',
    'robots.txt',
    'sitemap.xml',
    'admin/login.html',
    'admin/dashboard.html',
    'js/main.js',
    'js/stay-notices.js',
    'css/styles.css',
    'assets/logo.png',
  ]) {
    assert.equal(existsSync(join(OUT, rel)), true, `expected public file ${rel}`);
  }

  const files = walk(OUT);
  for (const rel of files) {
    assert.equal(rel.startsWith('api/'), false, `api source leaked: ${rel}`);
    assert.equal(rel.startsWith('db/'), false, `sql leaked: ${rel}`);
    assert.equal(rel.startsWith('_archive/'), false, `archive leaked: ${rel}`);
    assert.equal(rel.endsWith('.sql'), false, `sql leaked: ${rel}`);
    assert.equal(rel.endsWith('.test.js'), false, `test leaked: ${rel}`);
    assert.equal(rel.endsWith('.md'), false, `markdown leaked: ${rel}`);
  }

  for (const rel of [
    'api/admin.js',
    'db/pricing-schema.sql',
    'package.json',
    'vercel.json',
    'README.md',
    'js/keypad-guide.test.js',
  ]) {
    assert.equal(existsSync(join(OUT, rel)), false, `internal file published: ${rel}`);
  }

  const privacy = readFileSync(join(OUT, 'privacy.html'), 'utf8');
  assert.match(privacy, /for security/);
  assert.doesNotMatch(privacy, /rate-limiting repeated attempts/);
  assert.doesNotMatch(privacy, /Rate-limiting/);
  assert.doesNotMatch(privacy, /guest portal and admin area/);
  assert.doesNotMatch(privacy, /Security logs/);
  assert.doesNotMatch(privacy, /Visit records/);
  assert.doesNotMatch(privacy, /Administrative access requires two-factor authentication/);
  assert.match(privacy, /Vercel/);
  assert.match(privacy, /Supabase/);
  assert.match(privacy, /Stripe/);
  assert.match(privacy, /Resend/);
  assert.match(privacy, /Anthropic/);
});

test('serverless API handlers remain at the project root', () => {
  for (const rel of [
    'api/admin.js',
    'api/admin-auth.js',
    'api/bookings.js',
    'api/guest-auth.js',
    'api/pricing.js',
    'api/stripe.js',
    'api/chat.js',
    'api/events.js',
    'api/recommendations.js',
    'api/visitor-log.js',
    'api/cron.js',
    'api/_lib/supabase.js',
    'js/airbnb-placeholder.js',
  ]) {
    assert.equal(existsSync(join(ROOT, rel)), true, `missing runtime file ${rel}`);
  }
});
