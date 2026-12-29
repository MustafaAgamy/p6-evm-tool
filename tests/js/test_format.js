/**
 * Unit tests for ui/modules/format.js
 * Run: node tests/js/test_format.js
 */
import assert from 'node:assert/strict';
import { fmtEGP, fmtMoney, fmtSPI, fmtDate, kpiColor, escapeHtml } from '../../ui/modules/format.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

// ── fmtEGP ────────────────────────────────────────────────────────────────
console.log('\nfmtEGP');

test('null returns em-dash',      () => assert.equal(fmtEGP(null), '—'));
test('undefined returns em-dash', () => assert.equal(fmtEGP(undefined), '—'));
test('zero',                      () => assert.equal(fmtEGP(0), '0'));
test('no currency label (Decision 013)', () => assert.doesNotMatch(fmtEGP(1500) + fmtEGP(2_500_000) + fmtEGP(3e9), /EGP|\$/));
test('small number no M/B suffix',  () => assert.doesNotMatch(fmtEGP(999999), /[MB]$/));
test('millions → M suffix',       () => assert.match(fmtEGP(2_500_000), /^2\.5M/));
test('millions one decimal place',() => assert.match(fmtEGP(1_100_000), /^1\.1M/));
test('billions → B suffix',       () => assert.match(fmtEGP(3_200_000_000), /^3\.20B/));
test('billions two decimal places',() => assert.match(fmtEGP(1_000_000_000), /^1\.00B/));
test('negative millions',         () => assert.match(fmtEGP(-1_500_000), /^-1\.5M/));
test('negative billions',         () => assert.match(fmtEGP(-2_000_000_000), /^-2\.00B/));
test('just at billion threshold', () => assert.match(fmtEGP(1_000_000_000), /B$/));
test('just below billion → M',    () => assert.match(fmtEGP(999_999_999), /M$/));
test('just at million threshold', () => assert.match(fmtEGP(1_000_000), /M$/));
test('just below million → no suffix', () => assert.doesNotMatch(fmtEGP(999_999), /[MB]$/));

// ── fmtMoney / fmtSPI (Decision 013) ─────────────────────────────────────
console.log('\nfmtMoney / fmtSPI');
test('money in full to 2 decimals, no label', () => assert.equal(fmtMoney(652633400.0539386), '652,633,400.05'));
test('money zero', () => assert.equal(fmtMoney(0), '0.00'));
test('money null → em-dash', () => assert.equal(fmtMoney(null), '—'));
test('SPI as a % to 2 decimals', () => assert.equal(fmtSPI(0.641589876872207), '64.16%'));
test('SPI 1 → 100.00%', () => assert.equal(fmtSPI(1), '100.00%'));
test('SPI null → em-dash', () => assert.equal(fmtSPI(null), '—'));

// ── fmtDate ───────────────────────────────────────────────────────────────
console.log('\nfmtDate');

test('null returns em-dash',         () => assert.equal(fmtDate(null), '—'));
test('undefined returns em-dash',    () => assert.equal(fmtDate(undefined), '—'));
test('empty string returns em-dash', () => assert.equal(fmtDate(''), '—'));
test('valid ISO contains year 2024', () => assert.match(fmtDate('2024-07-01'), /2024/));
test('valid ISO contains Jul',       () => assert.match(fmtDate('2024-07-01'), /Jul/));
test('valid ISO is not em-dash',     () => assert.notEqual(fmtDate('2024-07-01'), '—'));
test('invalid string returned as-is',() => assert.equal(fmtDate('not-a-date'), 'not-a-date'));
test('random text returned as-is',   () => assert.equal(fmtDate('hello'), 'hello'));

// ── kpiColor ──────────────────────────────────────────────────────────────
console.log('\nkpiColor');

test('null → color-neutral',             () => assert.equal(kpiColor(null, 'delay'), 'color-neutral'));
test('undefined → color-neutral',        () => assert.equal(kpiColor(undefined, 'index'), 'color-neutral'));
test('delay positive → color-red',       () => assert.equal(kpiColor(5, 'delay'), 'color-red'));
test('delay 1 → color-red',             () => assert.equal(kpiColor(1, 'delay'), 'color-red'));
test('delay zero → color-green',         () => assert.equal(kpiColor(0, 'delay'), 'color-green'));
test('delay negative → color-green',     () => assert.equal(kpiColor(-3, 'delay'), 'color-green'));
test('index < 0.85 → color-red',         () => assert.equal(kpiColor(0.8, 'index'), 'color-red'));
test('index 0.0 → color-red',           () => assert.equal(kpiColor(0.0, 'index'), 'color-red'));
test('index exactly 0.85 → color-amber',() => assert.equal(kpiColor(0.85, 'index'), 'color-amber'));
test('index 0.9 → color-amber',          () => assert.equal(kpiColor(0.9, 'index'), 'color-amber'));
test('index 0.99 → color-amber',         () => assert.equal(kpiColor(0.99, 'index'), 'color-amber'));
test('index exactly 1.0 → color-green', () => assert.equal(kpiColor(1.0, 'index'), 'color-green'));
test('index 1.1 → color-green',          () => assert.equal(kpiColor(1.1, 'index'), 'color-green'));
test('index 1.5 → color-green',          () => assert.equal(kpiColor(1.5, 'index'), 'color-green'));
test('unknown type → color-neutral',     () => assert.equal(kpiColor(5, 'unknown'), 'color-neutral'));

// ── escapeHtml ────────────────────────────────────────────────────────────
console.log('\nescapeHtml');

test('null → empty string',          () => assert.equal(escapeHtml(null), ''));
test('undefined → empty string',     () => assert.equal(escapeHtml(undefined), ''));
test('ampersand escaped',            () => assert.equal(escapeHtml('a&b'), 'a&amp;b'));
test('less-than escaped',            () => assert.equal(escapeHtml('<script>'), '&lt;script&gt;'));
test('double-quote escaped',         () => assert.equal(escapeHtml('"quoted"'), '&quot;quoted&quot;'));
test('plain string unchanged',       () => assert.equal(escapeHtml('hello world'), 'hello world'));

// ── Summary ────────────────────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
