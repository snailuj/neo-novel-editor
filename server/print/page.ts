// One page of the browser, holding a book's HTML, which is not trusted: it came in a request. It is
// answered at an address that does not exist, under a policy that lets it use what it carries
// itself and nothing else, so it reaches no network and no file, and no script of its own runs.
// Ours are run from outside the page.
import type { Setup } from '../../src/print/layout.ts';
import type { Browser, BrowserEvent } from './browser.ts';

const ADDRESS = 'http://book.invalid/';
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
const HEADERS = Object.entries({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': POLICY, 'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off' }).map(([name, value]) => ({ name, value }));
const PIECE = 1024 * 1024;

export class PageFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageFailed';
  }
}

export interface PrintPage {
  /** Runs a script of ours and gives what its promise comes to. */
  run(script: string): Promise<any>;
  print(setup: Setup): Promise<Buffer>;
  close(): Promise<void>;
}

const asked = (s: Setup) => ({
  paperWidth: s.width, paperHeight: s.height, marginTop: s.margin, marginBottom: s.margin, marginLeft: s.margin, marginRight: s.margin,
  printBackground: s.background, preferCSSPageSize: s.cssSize, generateTaggedPDF: s.tagged, generateDocumentOutline: s.outline, transferMode: 'ReturnAsStream',
});

export async function openPage(browser: Browser, html: string): Promise<PrintPage> {
  const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.call('Target.attachToTarget', { targetId, flatten: true });
  const call = (method: string, params?: object) => browser.call(method, params, sessionId);
  let served = false;
  let crashed: (err: Error) => void = () => {};
  const crash = new Promise<never>((_resolve, reject) => { crashed = reject; });
  crash.catch(() => {}); // told to whoever waits at the time
  let loaded: () => void = () => {};
  const ready = new Promise<void>((resolve) => { loaded = resolve; });
  const answer = ({ requestId }: BrowserEvent['params']) => {
    // the page's own address once; of anything after it, `Aborted` also leaves the page where it is
    const reply = served ? call('Fetch.failRequest', { requestId, errorReason: 'Aborted' })
      : call('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: HEADERS, body: Buffer.from(html, 'utf8').toString('base64') });
    served = true;
    reply.catch(crashed);
  };
  const hears: Record<string, (params: BrowserEvent['params']) => void> = {
    'Fetch.requestPaused': answer,
    'Page.loadEventFired': () => { if (served) loaded(); },
    'Inspector.targetCrashed': () => crashed(new PageFailed('the page crashed')),
  };
  browser.onEvent((event) => { if (event.sessionId === sessionId) hears[event.method]?.(event.params); });
  await call('Page.enable');
  await call('Inspector.enable');
  await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  const orCrash = <T>(work: Promise<T>): Promise<T> => Promise.race([work, crash]);
  await orCrash(call('Page.navigate', { url: ADDRESS }));
  await orCrash(ready);

  return {
    async run(script) {
      const { result, exceptionDetails } = await orCrash(call('Runtime.evaluate', { expression: script, awaitPromise: true, returnByValue: true }));
      if (exceptionDetails) throw new PageFailed(`the page's layout failed: ${String(exceptionDetails.exception?.description ?? exceptionDetails.text).split('\n')[0]}`);
      return result.value;
    },
    async print(setup) {
      const { stream } = await orCrash(call('Page.printToPDF', asked(setup)));
      const pieces: Buffer[] = [];
      for (let eof = false; !eof;) {
        const piece = await orCrash(call('IO.read', { handle: stream, size: PIECE }));
        pieces.push(Buffer.from(piece.data, piece.base64Encoded ? 'base64' : 'utf8'));
        eof = piece.eof;
      }
      await call('IO.close', { handle: stream });
      return Buffer.concat(pieces);
    },
    close: () => browser.call('Target.closeTarget', { targetId }).then(() => {}),
  };
}
