// The phone's page as built now, on a real server, for a spec to open in Chromium.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import { appDevice } from '../support/sign-in.ts';
import { withoutHooks } from '../support/without-hooks.mjs';

const root = path.resolve(import.meta.dirname, '../..');

export const note = (title, body, type = 'lore') => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<meta name="type" content="${type}">
</head>
<body>
<h1>${title}</h1>
${body}
</body>
</html>
`;

/** A clone holding `files`, served with these folders. */
export async function vault(files, folders = 'inbox,lore,projects,sources,writing') {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-vault-'));
  const repo = path.join(temp, 'repo');
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  }
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Writer', '-c', 'user.email=writer@example.invalid', ...args], { encoding: 'utf8' });
  git('init', '-q');
  withoutHooks(repo);
  git('add', '.');
  git('commit', '-qm', 'notes');
  execFileSync(process.execPath, [path.join(root, 'tools/web-www.mjs'), '--out', path.join(temp, 'www')], { stdio: 'pipe' });
  const child = spawn(process.execPath, [path.join(root, 'server/main.ts'), '--repo', repo, '--folders', folders, '--state', path.join(temp, 'state'), '--author', 'Writer <writer@example.invalid>', '--librarian', 'Shelf Hand <shelf@example.invalid>', '--port', '0', '--web', path.join(temp, 'www')], { stdio: ['ignore', 'pipe', 'pipe'] });
  const port = await new Promise((resolve, reject) => {
    let said = '';
    const read = (chunk) => {
      said += chunk;
      const line = said.split('\n').find((l) => l.includes('"listening"'));
      if (line) resolve(JSON.parse(line).address.port);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', (code) => reject(new Error(`the server stopped (${code}): ${said}`)));
  });
  // the phone signs in as an app does, so no spec of the notes themselves has a check to pass
  const app = await appDevice(path.join(temp, 'state'));
  const browser = await chromium.launch();
  return {
    git, repo,
    read: (name) => fs.readFileSync(path.join(repo, name), 'utf8'),
    write: (name, text) => fs.writeFileSync(path.join(repo, name), text),
    remove: (name) => fs.rmSync(path.join(repo, name)),
    /** A phone with its own storage; what its page throws or logs as an error is in `errors`. */
    async phone({ context, device = 'Pixel 7' } = {}) {
      const own = context ?? await browser.newContext({ ...devices[device], extraHTTPHeaders: app.headers });
      const page = await own.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
      await page.goto(`http://127.0.0.1:${port}/`);
      return { context: own, page, errors };
    },
    async close() {
      await browser.close();
      child.kill('SIGKILL');
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** A finger on the page, as the browser tells of one: it comes down on something, and a while later lifts, or scrolls away. */
export async function finger(page) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, touchPoints = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  return {
    async down(at) {
      const { x, y, width, height } = await at.boundingBox();
      await touch('touchStart', [{ x: x + width / 2, y: y + height / 2 }]);
    },
    up: () => touch('touchEnd'),
    away: () => touch('touchCancel'),
  };
}
