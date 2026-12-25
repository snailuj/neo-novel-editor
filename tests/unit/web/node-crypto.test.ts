// A page served over plain http has no crypto.subtle, so the bundle carries its own SHA-1.
// Rule: for any bytes, in any split, it gives the digest node gives.
import assert from 'node:assert/strict';
import { createHash as nodeHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { createHash } from '../../../src/web/node-crypto.ts';

test('the browser SHA-1 agrees with node for every length around a block edge, and for long input', () => {
  for (const size of [...Array(130).keys(), 1000, 65_537, 1_000_003]) {
    const bytes = randomBytes(size);
    assert.equal(createHash('sha1').update(`blob ${size}\0`).update(bytes).digest('hex'), nodeHash('sha1').update(`blob ${size}\0`).update(bytes).digest('hex'), `${size} bytes`);
  }
});

test('text counts as UTF-8', () => {
  const text = 'Novin’a 🜁 café';
  assert.equal(createHash('sha1').update(text).digest('hex'), nodeHash('sha1').update(text).digest('hex'));
});

test('any other digest is refused rather than answered wrongly', () => {
  assert.throws(() => createHash('sha256'), /sha256/);
});
