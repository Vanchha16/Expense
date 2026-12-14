// Builds the preview (no server needed) and inlines its script and styles into one HTML file:
// dist-preview/money-tracker-preview.html
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

execSync('npx vite build --mode preview', { stdio: 'inherit', env: { ...process.env, VITE_PREVIEW: '1' } });
const dir = 'dist-preview';
let html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const read = (href) => fs.readFileSync(path.join(dir, href.replace(/^\//, '')), 'utf8');

html = html
  .replace(/<link rel="manifest"[^>]*>\s*/g, '')
  .replace(/<link rel="icon"[^>]*>\s*/g, '')
  .replace(/<meta name="apple-mobile-web-app-capable"[^>]*>\s*/g, '')
  .replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, href) => `<style>${read(href)}</style>`);
let js = '';
html = html.replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (_, src) => { js = read(src); return ''; });
// Script goes last in <body>; '</script' inside the bundle would end the tag early.
// Function replacements, so "$&" or "$'" inside the bundle are inserted as written.
html = html.replace('</body>', () => `<script type="module">${js.replace(/<\/script/gi, () => '<\\/script')}</script>\n</body>`);
html = html.replace('<title>Money in and out</title>', () => `<title>Money in and out</title>
  <meta name="claude:search" content="A phone-first money tracker for daily payments in and out, in US dollars and Cambodian riel. You add payments with a category and note, paste bank payment alerts to log them automatically, set repeat payments like rent, and see day and month totals, a daily spending chart and spending by category. Clean white cards with red and green figures and a bottom tab bar. Also called an expense tracker or cash book.">`);
const out = path.join(dir, 'money-tracker-preview.html');
fs.writeFileSync(out, html);
console.log(`${out}: ${(html.length / 1024).toFixed(0)} KB`);
