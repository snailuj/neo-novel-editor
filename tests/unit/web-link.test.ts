// Links that leave NEO (web-link.ts, link-open.ts). Only a web or an email address is
// handed to the person's computer, and both sides of the window check it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openWebLink } from '../../src/hoard/link-open.ts';
import { openOutside } from '../../src/hoard/web-link.ts';

const OUTSIDE: [string, string][] = [
  ['https://example.org/tide?at=noon#low', 'https://example.org/tide?at=noon#low'],
  ['HTTP://Example.ORG/Quay', 'http://example.org/Quay'],
  ['mailto:keeper@example.org?subject=Salt%20and%20tar', 'mailto:keeper@example.org?subject=Salt%20and%20tar'],
  ['https://example.org/@keeper?to=a@b.example#c@d', 'https://example.org/@keeper?to=a@b.example#c@d'],
  ['https://example.org/salt tar', 'https://example.org/salt%20tar'],
];
const KEPT_IN = [
  'file:///etc/hosts', 'javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,hello', 'vbscript:run',
  'ftp://example.org/tide', 'smb://example.org/share', 'x-made-up:thing', '//example.org/tide', 'People/Keeper.pdf',
  '/etc/hosts', 'C:\\Windows\\System32\\calc.exe', '#early', 'example.org', '',
  // a name or password before the @, which can pass for the site itself
  'https://example.org@quay.example/tide', 'http://keeper:lamp@example.org/', 'HTTPS://:lamp@example.org/', 'https://keeper%40example.org@quay.example',
];
const refusal = (href: string) => `NEO opens links to your own notes and to web and email addresses only. This one goes to ${href}`;

const computer = () => {
  const opened: string[] = [];
  return { opened, open: async (url: string) => { opened.push(url); } };
};

test('only an http, https or mailto address is ever handed to the person\'s computer', async () => {
  for (const [href, url] of OUTSIDE) {
    const { opened, open } = computer();
    await openWebLink({ href }, open);
    assert.deepEqual(opened, [url], href);
  }
  for (const href of KEPT_IN) {
    const { opened, open } = computer();
    await assert.rejects(openWebLink({ href }, open), TypeError, href);
    assert.deepEqual(opened, [], href);
  }
});

test('a request that is not one address is refused before anything is opened', async () => {
  for (const payload of [{}, { href: 7 }, { href: ['https://example.org'] }, { href: 'https://example.org', with: 'calc' }, 'https://example.org', null]) {
    const { opened, open } = computer();
    await assert.rejects(openWebLink(payload, open), TypeError, JSON.stringify(payload));
    assert.deepEqual(opened, [], JSON.stringify(payload));
  }
});

function window_(reply: () => Promise<unknown> = async () => ({ opened: true })) {
  const seen = { asked: [] as unknown[], told: [] as string[] };
  const neo = { invoke: (channel: string, payload: unknown) => { seen.asked.push([channel, payload]); return reply(); } };
  return { seen, follow: (href: string) => openOutside(neo, href, (text) => seen.told.push(text)) };
}

test('a link that leaves NEO is either asked to be opened or says why it is not', async () => {
  for (const [href] of OUTSIDE) {
    const { seen, follow } = window_();
    await follow(href);
    assert.deepEqual(seen, { asked: [['link.open', { href }]], told: [] }, href);
  }
  for (const href of KEPT_IN) {
    const { seen, follow } = window_();
    await follow(href);
    assert.deepEqual(seen, { asked: [], told: [refusal(href)] }, href);
  }
});

test('a link the computer would not open says so', async () => {
  const { seen, follow } = window_(async () => { throw new Error('no mail program'); });
  await follow('mailto:keeper@example.org');
  assert.deepEqual(seen.told, ['The link could not be opened: no mail program. Try it again.']);
});
