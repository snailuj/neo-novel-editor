// Builds the quick capture page's service worker into a built page folder, last: it names the
// very files it holds by their hashes. web-www.mjs calls it; alone it redoes a folder's worker.
//   node tools/web-capture-sw.mjs <dir>
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** What the page loads, read from what its markup, style sheet and manifest name. */
async function needs(out) {
  const read = (file) => readFile(path.join(out, file), 'utf8');
  const markup = [...(await read('capture.html')).matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)];
  const styles = [...(await read('capture.css')).matchAll(/url\("([^"]+)"\)/g)];
  const { icons } = JSON.parse(await read('capture.webmanifest'));
  const named = [...markup, ...styles].map((match) => match[1]).concat(icons.map((icon) => icon.src));
  return ['/capture', ...new Set(named.map((file) => path.posix.join('/', file)))].sort();
}

export async function buildCaptureWorker(out) {
  const files = {};
  for (const url of await needs(out)) {
    const bytes = await readFile(path.join(out, url === '/capture' ? 'capture.html' : url));
    files[url] = createHash('sha1').update(bytes).digest('hex');
  }
  const cache = `capture-${createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16)}`;
  await build({
    entryPoints: { 'capture-sw': 'src/web/capture-sw.ts' },
    absWorkingDir: root,
    outdir: out,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    define: { FILES: JSON.stringify(files), CACHE: JSON.stringify(cache) },
    logLevel: 'warning',
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error('usage: node tools/web-capture-sw.mjs <dir>');
  await buildCaptureWorker(path.resolve(process.argv[2]));
}
