// Rule: a line that looks like it holds a credential is named by its number, and its value
// goes nowhere; a placeholder, a path or a short word is not one. The strings are built
// here from parts, so no scanner takes this file for a leak.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWallLine, secretLines } from '../../../src/librarian/inbox/patterns.ts';

const body = 'a1B2'.repeat(6);
const flagged = (line: string) => secretLines(`Gate times\n${line}\n`).length === 1;

test('every shape of token is a credential, on its own line number', () => {
  const tokens = [
    ['sk', 'ant', body].join('-'), ['sk', body].join('-'), `AKIA${'Q7'.repeat(8)}`, `ghp_${body}`, `github_pat_${body}`,
    ['-----BEGIN RSA PRIVATE', 'KEY-----'].join(' '),
  ];
  for (const token of tokens) assert.deepEqual(secretLines(`Gate times\n\nthe lock: ${token}\n`), [3], token.slice(0, 6));
  // glued to a word it is part of the word
  assert.equal(flagged(`ri${['sk', body].join('-')}`), false);
});

test('a named value of some length is a credential, whatever the name and the sign', () => {
  for (const name of ['api_key', 'API-Key', 'apikey', 'password', 'Token', 'secret']) {
    for (const sign of [': ', ' = ', '=']) assert.equal(flagged(`${name}${sign}"${body}"`), true, name + sign);
  }
  assert.equal(flagged(`password: ${'x9'.repeat(6)}`), true);
  assert.equal(flagged(`password: ${'x9'.repeat(5)}z`), false);
  assert.equal(flagged(`mypassword: ${body}`), false);
});

test('a placeholder, a variable or a path is not a credential', () => {
  for (const value of ['<your key goes here>', `$${'{HARBOUR_TOKEN}'}`, '$HARBOUR_TOKEN_NAME', 'REDACTED', 'example-value-here',
    '~/.config/harbour/key', '/etc/harbour/key.txt', 'e.g. the one on the wall', 'xxxxxxxxxxxxxxxx']) {
    assert.equal(flagged(`token: ${value}`), false, value);
  }
  // quoted or in code marks, it is the same value
  for (const mark of ['"', "'", '`']) assert.equal(flagged(`token: ${mark}$HARBOUR_TOKEN_NAME${mark}`), false, mark);
  // only a whole value is a placeholder
  assert.equal(flagged(`token: REDACTED${body}`), true);
});

test('a wall line is tags and links, or a Key:: field, and never prose', () => {
  for (const line of ['#tide', '#tide #gate/north', '[[Harbour]] [[The Gate|gate]]', 'Tags: #tide #gate', 'Type:: #type/atom', 'Related::']) {
    assert.equal(isWallLine(line), true, line);
  }
  for (const line of ['The tide rose.', '# Heading', 'Tags: tide', '#tide and more', 'Type: atom', 'See, Type:: there']) {
    assert.equal(isWallLine(line), false, line);
  }
});
