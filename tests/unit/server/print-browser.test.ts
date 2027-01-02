// Rule A-Printed-Book-Uses-Only-What-It-Carries: whatever the HTML of a print job holds, the page
// it makes in the computer's real browser reaches no network and no file and runs no script of its
// own, and what it does carry is printed: the words, a picture in it, the numbers and the sizes.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startBrowser, type Browser } from '../../../server/print/browser.ts';
import type { FoundBrowser } from '../../../server/print/find.ts';
import { openPage } from '../../../server/print/page.ts';
import { openPrinting, type Printing } from '../../../server/printing.ts';
import { testBrowser } from '../../support/print-browser.ts';
import { captureLog } from './hoard.ts';
import { until } from './wait.ts';

const found: FoundBrowser | null = await testBrowser();
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const latin1 = (pdf: Buffer) => pdf.toString('latin1');
/** Each page's size in points, in the order of the file. */
const boxes = (pdf: Buffer) => [...latin1(pdf).matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
const hasTool = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();
/** The words of one page, where pdftotext is on this computer. */
function words(dir: string, pdf: Buffer, page: number): string {
  const file = path.join(dir, 'read.pdf');
  writeFileSync(file, pdf);
  return execFileSync('pdftotext', ['-f', String(page), '-l', String(page), '-layout', file, '-'], { encoding: 'utf8' });
}

const para = '<p>The tide came in over the stones, and the gulls rose over the harbour again.</p>';
const book = (body: string, head = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>The Slow Tide</title>${head}</head><body>${body}</body></html>`;

describe('in the computer\'s own browser', { skip: found ? false : 'no browser of the Chromium family is on this computer' }, () => {
  let dir: string;
  let printing: Printing;
  const { lines, log } = captureLog();
  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'neo-print-real-'));
    printing = await openPrinting({ state: path.join(dir, 'state'), log, find: async () => found });
  });
  after(async () => {
    await printing.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const profiles = () => readdirSync(path.join(dir, 'state', 'print'));
  const start = async (job: object) => (await printing.handle('POST', '', async () => job)).json as { job: { id: string } };
  const look = async (id: string) => (await printing.handle('GET', `/${id}`, async () => null)).json as any;
  const ended = (id: string) => until(async () => { const job = await look(id); return job.state === 'running' ? null : job; }, 'the end of the job', { every: 50 });
  async function print(job: object) {
    const { job: { id } } = await start(job);
    const done = await ended(id);
    assert.equal(done.state, 'done', JSON.stringify([done, lines.at(-1), lines.findLast((l) => l.msg === 'print.failed')]));
    const files: Record<string, Buffer> = {};
    for (const { name, bytes } of done.files) {
      const reply = await printing.handle('GET', `/${id}/${name}`, async () => null);
      assert.equal(reply.headers!['Content-Type'], 'application/pdf');
      assert.equal(reply.bytes!.length, bytes);
      files[name] = reply.bytes!;
    }
    assert.deepEqual(profiles(), [], 'the profile is gone');
    return { ...done, files };
  }

  test('a reading copy is printed on the paper asked for, with its contents numbered from the story\'s first page', async () => {
    const chapter = (n: number) => `<h2 id="c${n}" style="break-before:page">Chapter ${n}</h2>${para.repeat(60)}`;
    const html = book(`<h1>The Slow Tide</h1><nav data-p1="c1"><p><a href="#c1">One</a> <span class="toc-pg" data-for="c1"></span></p><p><a href="#c2">Two</a> <span class="toc-pg" data-for="c2"></span></p></nav>${chapter(1)}${chapter(2)}`);
    for (const [paper, size] of [['Letter', [612, 792]], ['A4', [595, 842]]] as const) {
      const { files } = await print({ kind: 'reading', html, paper });
      const pages = boxes(files.book);
      assert.ok(pages.length >= 5, String(pages.length));
      for (const [w, h] of pages) assert.ok(Math.abs(w! - size[0]) < 1.5 && Math.abs(h! - size[1]) < 1.5, `${w} x ${h}`);
      if (!hasTool) continue;
      const second = Array.from({ length: pages.length }, (_, i) => words(dir, files.book, i + 1)).findIndex((text) => text.includes('Chapter 2'));
      assert.match(words(dir, files.book, 1), new RegExp(`One 1\\s+Two ${second}\\s`), 'page 2 of the file is the story\'s page 1');
    }
  });

  test('a script is on Letter whatever the country, by its own margins', async () => {
    const { files } = await print({ kind: 'script', html: book('<p>INT. HARBOUR</p>', '<style>@page { size: 8.5in 11in; margin: 0 }</style>') });
    assert.deepEqual(boxes(files.book), [[612, 792]]);
  });

  test('a paperback has its trim, an even count, mirrored margins, and a cover as wide as its pages make it', async () => {
    const html = book(`<section>${'<p>Title page</p>'}</section><section class="pg1">${para.repeat(400)}</section>`, `<style>
      @page { size: 5in 8in; margin: 0.7in 0.6in; }
      @page :left { margin-left: 0.6in; margin-right: __NEO_GUTTER__; @bottom-left { content: counter(page); } }
      @page :right { margin-left: __NEO_GUTTER__; margin-right: 0.6in; @bottom-right { content: counter(page); } }
      body { font: 11pt serif; } p { margin: 0; } .pg1 { break-before: right; } .neo-pad { break-before: page; }</style>`);
    const done = await print({ kind: 'paperback', html, trim: '5x8', paper: 'cream', pagesGuess: 30, title: 'The Slow Tide', author: 'A. Writer', locale: 'fr' });
    const pages = boxes(done.files.book);
    assert.equal(pages.length, done.pages);
    assert.equal(done.pages % 2, 0);
    assert.ok(pages.every(([w, h]) => w === 360 && h === 576), String(pages[0]));
    assert.deepEqual([done.tooFew, done.tooMany, done.spine], [done.pages < 24, false, +(done.pages * 0.0025).toFixed(3)]);
    const [[w, h]] = boxes(done.files.cover) as [[number, number]];
    assert.ok(Math.abs(w / 72 - (10.25 + done.pages * 0.0025)) < 0.0005, `${w / 72} in`);
    assert.equal(h / 72, 8.25);
    if (!hasTool) return;
    assert.match(words(dir, done.files.cover, 1), /COUVERTURE/, 'its words are in the writer\'s language');
    const left = (page: number) => Math.min(...words(dir, done.files.book, page).split('\n').filter((l) => /tide|gulls/.test(l)).map((l) => l.search(/\S/)));
    assert.match(words(dir, done.files.book, 3), /\n {20,}1\s*$/, 'the story\'s first page is 1, at the outside corner');
    assert.match(words(dir, done.files.book, 4), /\n ? ? ?2\s*$/);
    assert.ok(left(3) >= left(4));
  });

  test('a manuscript is laid out and its pages counted', async () => {
    const done = await print({ kind: 'manuscript', paper: 'A4', html: book(`<section class="pg1">${para.repeat(200)}</section>`, '<style>@page { size: 210mm 297mm; margin: 1in; }</style>') });
    assert.ok(done.pages > 2);
    assert.equal(boxes(done.files.book).length, done.pages);
    assert.ok(boxes(done.files.book).every(([w, h]) => Math.abs(w! - 595.27) < 0.02 && Math.abs(h! - 841.89) < 0.02), String(boxes(done.files.book)[0]));
  });

  describe('A-Printed-Book-Uses-Only-What-It-Carries', () => {
    let browser: Browser;
    let listener: ReturnType<typeof createNetServer>;
    let calls = 0;
    let at: string;
    let secret: string;
    before(async () => {
      listener = createNetServer((socket) => { calls++; socket.on('error', () => {}); socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n'); });
      await new Promise<void>((resolve) => { listener.listen(0, '127.0.0.1', resolve); });
      at = `127.0.0.1:${(listener.address() as AddressInfo).port}`;
      writeFileSync(path.join(dir, 'secret.html'), '<body style="background:red">gloopword</body>');
      writeFileSync(path.join(dir, 'secret.css'), 'body { color: rgb(1, 2, 3) !important }');
      writeFileSync(path.join(dir, 'secret.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><text>gloopword</text></svg>');
      secret = pathToFileURL(path.join(dir, 'secret')).href;
      browser = startBrowser({ path: found!.path, profile: path.join(dir, 'profile'), log });
    });
    after(async () => { await browser.end(); listener.close(); });

    /** Each way a page has to fetch something, at an address. */
    const WAYS: Record<string, (url: string) => string> = {
      picture: (url) => `<img src="${url}.svg">`,
      'picture of a style': (url) => `<p style="background:url('${url}.svg')">x</p>`,
      stylesheet: (url) => `<link rel="stylesheet" href="${url}.css">`,
      'import in a style': (url) => `<style>@import url("${url}.css");</style>`,
      font: (url) => `<style>@font-face { font-family: q; src: url("${url}.ttf"); } p { font-family: q; }</style>`,
      frame: (url) => `<iframe src="${url}.html"></iframe>`,
      object: (url) => `<object data="${url}.html"></object><embed src="${url}.html">`,
      'frame within a frame': (url) => `<iframe srcdoc="<iframe src='${url}.html'></iframe><img src='${url}.svg'>"></iframe>`,
      'going elsewhere': (url) => `<meta http-equiv="refresh" content="0;url=${url}.html">`,
      'a connection ahead of time': (url) => `<link rel="preconnect" href="${url}"><link rel="dns-prefetch" href="${url}"><link rel="preload" as="image" href="${url}.svg"><link rel="prefetch" href="${url}.html">`,
      script: (url) => `<script src="${url}.js"></script><script>fetch('${url}.html')</script><img src="x" onerror="fetch('${url}.html')">`,
      video: (url) => `<video src="${url}.mp4" poster="${url}.svg" autoplay></video>`,
    };
    for (const [way, html] of Object.entries(WAYS)) {
      test(`${way}: neither the network nor a file answers it, and the words are printed`, async () => {
        for (const url of [`http://${at}/secret`, `//${at}/secret`, `http://localhost:${at.split(':')[1]}/secret`, secret, secret.replace('file:///', 'file:/')]) {
          const page = await openPage(browser, book(`${html(url)}${para}`));
          // what was to be fetched has had its time
          await page.run('new Promise((resolve) => { setTimeout(resolve, 150); })');
          const seen = await page.run(`({ at: location.href, words: document.body.innerText.includes('The tide came in'), color: getComputedStyle(document.body).color,
            wide: [...document.images].filter((i) => i.naturalWidth > 0).length, loaded: performance.getEntriesByType('resource').filter((r) => r.decodedBodySize > 0).length })`);
          assert.deepEqual(seen, { at: 'http://book.invalid/', words: true, color: 'rgb(0, 0, 0)', wide: 0, loaded: 0 }, url);
          const pdf = await page.print({ width: 8.5, height: 11, margin: 1, background: true, cssSize: false, tagged: false, outline: false });
          assert.equal(boxes(pdf).length, 1);
          if (hasTool) {
            assert.match(words(dir, pdf, 1), /The tide came in/);
            assert.doesNotMatch(words(dir, pdf, 1), /gloopword/);
          }
          await page.close();
        }
        assert.equal(calls, 0, 'nobody called');
      });
    }

    test('the twins: a picture it carries is shown, and the one who listens does hear a call', async () => {
      const page = await openPage(browser, book(`<img src="${PNG}">${para}`));
      assert.equal(await page.run('document.images[0].naturalWidth'), 1);
      await page.close();
      await new Promise<void>((resolve) => { connect(Number(at.split(':')[1]), '127.0.0.1').on('data', () => {}).on('close', () => resolve()); });
      assert.equal(calls, 1);
      calls = 0;
    });

    test('no script of the page runs, in any form, and ours does', async () => {
      const page = await openPage(browser, book(`<script>window.ran = 1</script><script type="module">window.ran = 2</script><img src="x" onerror="window.ran = 3"><svg onload="window.ran = 4"></svg>
        <body onload="window.ran = 5"><details open ontoggle="window.ran = 6">x</details><iframe srcdoc="<script>parent.ran = 7</script>"></iframe><iframe src="javascript:parent.ran = 8"></iframe>`));
      await page.run('new Promise((resolve) => { setTimeout(resolve, 150); })');
      assert.equal(await page.run('window.ran ?? "no"'), 'no');
      await assert.rejects(page.run('Promise.reject(new Error("as it must"))'), /as it must/);
      await page.close();
    });
  });

  test('a browser that dies at work ends its job alone, and the next one is printed', async () => {
    lines.length = 0;
    const { job: { id } } = await start({ kind: 'manuscript', paper: 'A4', html: book(`<section class="pg1">${para.repeat(6_000)}</section>`) });
    const { pid } = await until(() => lines.find((l) => l.msg === 'print.browser.started') as unknown as { pid: number }, 'the browser');
    await until(() => existsSync(path.join(dir, 'state', 'print', profiles()[0] ?? 'none', 'Default')), 'the browser\'s profile');
    process.kill(pid, 'SIGKILL');
    const job = await ended(id);
    assert.deepEqual([job.state, job.error.code], ['failed', 'browser_ended']);
    assert.deepEqual(profiles(), []);
    await print({ kind: 'reading', html: book(para), paper: 'A4' });
  });

  test('a server that is killed takes the browser with it, and the profile goes at the next start', async () => {
    const state = path.join(dir, 'killed');
    const script = `
      const { openPrinting } = await import(${JSON.stringify(new URL('../../../server/printing.ts', import.meta.url).href)});
      const printing = await openPrinting({ state: ${JSON.stringify(state)}, log: (level, msg, data) => console.log(JSON.stringify({ msg, ...data })), find: async () => (${JSON.stringify(found)}) });
      await printing.handle('POST', '', async () => ({ kind: 'manuscript', paper: 'A4', html: ${JSON.stringify(para)}.repeat(8000) }));`;
    const server = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let said = '';
    server.stdout.on('data', (chunk) => { said += chunk; });
    const { pid } = await until(() => said.split('\n').filter((l) => l.includes('print.browser.started')).map((l) => JSON.parse(l))[0], 'the browser');
    await until(() => readdirSync(path.join(state, 'print')).some((n) => existsSync(path.join(state, 'print', n, 'Default'))), 'the profile');
    server.kill('SIGKILL');
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 'the end of the browser');
    const again = await openPrinting({ state, log, find: async () => found });
    assert.deepEqual(readdirSync(state), []);
    await again.close();
  });
});
