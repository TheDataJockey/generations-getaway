/**
 * Copy only public site files into dist/.
 *
 * Vercel serves outputDirectory as static files. The previous setting
 * (outputDirectory: ".") published the whole repo, including SQL,
 * server source, tests, and archived backups. Serverless functions
 * stay in /api at the project root and are not copied here.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'dist');

const PUBLIC_FILES = [
  'activate.html',
  'booking.html',
  'events.html',
  'index.html',
  'privacy.html',
  'recommendations.html',
  'robots.txt',
  'sitemap.xml',
  'welcome.html',
];

const PUBLIC_DIRS = ['admin', 'assets', 'css'];

const REQUIRED_PATHS = [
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
  'admin/pricing.html',
  'admin/settings.html',
  'admin/assistant.html',
  'css/styles.css',
  'js/main.js',
  'js/consent.js',
  'js/admin-idle.js',
  'js/stay-notices.js',
  'assets/logo.png',
];

const FORBIDDEN_PREFIXES = [
  'api/',
  'db/',
  '_archive/',
  'docs/',
  'scripts/',
  'node_modules/',
];

const FORBIDDEN_FILES = new Set([
  'package.json',
  'package-lock.json',
  'README.md',
  'vercel.json',
  '.gitignore',
  '.vercelignore',
]);

function copyFile(rel) {
  const src = join(ROOT, rel);
  if (!existsSync(src)) {
    throw new Error(`Missing public file: ${rel}`);
  }
  const dest = join(OUT, rel);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest);
}

function copyDir(rel) {
  const src = join(ROOT, rel);
  if (!existsSync(src)) {
    throw new Error(`Missing public directory: ${rel}`);
  }
  cpSync(src, join(OUT, rel), { recursive: true });
}

function copyPublicJs() {
  const srcDir = join(ROOT, 'js');
  const destDir = join(OUT, 'js');
  mkdirSync(destDir, { recursive: true });
  for (const name of readdirSync(srcDir)) {
    if (name.endsWith('.test.js')) continue;
    const src = join(srcDir, name);
    if (!statSync(src).isFile()) continue;
    cpSync(src, join(destDir, name));
  }
}

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, files);
    else files.push(relative(OUT, full).replaceAll('\\', '/'));
  }
  return files;
}

function assertSafeOutput() {
  const files = walk(OUT);
  const missing = REQUIRED_PATHS.filter((rel) => !existsSync(join(OUT, rel)));
  if (missing.length) {
    throw new Error(`Public build is missing: ${missing.join(', ')}`);
  }

  const leaked = files.filter((rel) => {
    if (FORBIDDEN_FILES.has(rel)) return true;
    if (FORBIDDEN_PREFIXES.some((prefix) => rel === prefix.slice(0, -1) || rel.startsWith(prefix))) {
      return true;
    }
    if (rel.endsWith('.sql') || rel.endsWith('.md') || rel.endsWith('.test.js')) return true;
    if (rel.startsWith('js/') && rel.endsWith('.test.js')) return true;
    return false;
  });

  if (leaked.length) {
    throw new Error(`Public build contains internal files: ${leaked.join(', ')}`);
  }
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

for (const file of PUBLIC_FILES) copyFile(file);
for (const dir of PUBLIC_DIRS) copyDir(dir);
copyPublicJs();
assertSafeOutput();

console.log(`Wrote public site to ${relative(ROOT, OUT)}/`);
