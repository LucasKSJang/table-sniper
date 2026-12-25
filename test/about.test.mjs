import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ABOUT_MAX, aboutText } from '../src/about.mjs';

test('aboutText joins the cuisine and the neighborhood with a middle dot', () => {
  assert.equal(aboutText('Italian', 'Greenwich Village'), 'Italian \u00b7 Greenwich Village');
});

test('aboutText gives the one part it can use, and null with none', () => {
  assert.equal(aboutText('Italian', undefined), 'Italian');
  assert.equal(aboutText(null, 'SoHo'), 'SoHo');
  assert.equal(aboutText(undefined, null), null);
  assert.equal(aboutText('', '   '), null);
});

test('a part that is not a string is left out', () => {
  for (const odd of [7, true, ['Italian'], { value: 'Italian' }, () => 'Italian']) {
    assert.equal(aboutText(odd, 'SoHo'), 'SoHo', String(odd));
    assert.equal(aboutText('Italian', odd), 'Italian', String(odd));
  }
});

test('whitespace in a part becomes single spaces, and none is left at its ends', () => {
  assert.equal(aboutText('  New \n\t American\u00a0', 'West\u2028Village '), 'New American \u00b7 West Village');
});

// The rules refuse a control character (src/rules.mjs), so one in a platform's answer would refuse the whole restaurant.
test('a control character in a part counts as whitespace', () => {
  assert.equal(aboutText('Steak\u0007 house\u0000', '\u0085SoHo'), 'Steak house \u00b7 SoHo');
});

test('a part may be 28 characters long, counted without its extra whitespace, and no longer', () => {
  const fits = `${'a'.repeat(20)} ${'b'.repeat(7)}`;
  assert.equal(fits.length, 28);
  assert.equal(aboutText(`  ${fits.replace(' ', '   ')} `, 'SoHo'), `${fits} \u00b7 SoHo`);
  assert.equal(aboutText(`${fits}b`, 'SoHo'), 'SoHo');
  assert.ok(aboutText(fits, fits).length <= ABOUT_MAX);
});

// DoorDash made the slots its labels come from for delivery (src/platforms/doordash.mjs).
test('a part with a number in it, such as a distance or a delivery time, is left out', () => {
  for (const number of ['0.5 mi', '25 min', 'Pier 17', '\u00bd mi']) {
    assert.equal(aboutText(number, 'SoHo'), 'SoHo', number);
    assert.equal(aboutText('Italian', number), 'Italian', number);
  }
});

test('a part with no letter is left out, and one in any alphabet is kept', () => {
  for (const marks of ['$$$$', '\u2014', '...', '\u2022']) assert.equal(aboutText(marks, 'SoHo'), 'SoHo', marks);
  assert.equal(aboutText('Caf\u00e9', '\u0421\u043e\u0445\u043e'), 'Caf\u00e9 \u00b7 \u0421\u043e\u0445\u043e');
});
