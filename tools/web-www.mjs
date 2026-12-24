// Builds the folder the server serves to a phone's browser: Pocket's page, with the storage
// half of its bridge replaced by one over the server's API, and the quick capture page.
//   node tools/web-www.mjs [--out <dir>]      (npm run web; web/www by default)
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args[0] !== '--out' || !args[1] || args.length > 2)) throw new Error('usage: node tools/web-www.mjs [--out <dir>]');
const out = args.length ? path.resolve(args[1]) : path.join(root, 'web', 'www');
const start = performance.now();

/** Every edit must find its place, so a change to Pocket's page stops the build instead of leaving a page with no bridge. */
function edit(html, from, to) {
  if (html.split(from).length !== 2) throw new Error(`pocket/www/index.html: expected one ${JSON.stringify(from)}`);
  return html.replace(from, () => to);
}

execFileSync(process.execPath, [path.join(root, 'scripts', 'pocket-www.js')], { stdio: 'pipe' });
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(path.join(root, 'pocket', 'www'), out, { recursive: true });

let index = await readFile(path.join(out, 'index.html'), 'utf8');
index = edit(index, '<title>NEO Pocket</title>', '<title>Neohoard</title>');
index = edit(index, '<link rel="stylesheet" href="pocket.css" />', '<link rel="stylesheet" href="pocket.css" />\n  <link rel="stylesheet" href="web.css" />');
index = edit(index, '<script src="pocket-bridge.js"></script>', '<script src="web-shell.js"></script>\n  <script src="pocket-bridge.js"></script>\n  <script src="web-bridge.js"></script>');
await writeFile(path.join(out, 'index.html'), index);
for (const file of ['web.css', 'capture.html', 'capture.css']) await cp(path.join(root, 'web', file), path.join(out, file));

await build({
  entryPoints: { 'web-shell': 'src/web/shell.ts', 'web-bridge': 'src/web/bridge.ts', capture: 'src/web/capture.ts' },
  absWorkingDir: root,
  outdir: out,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  alias: { 'node:crypto': './src/web/node-crypto.ts' },
  logLevel: 'warning',
});
console.log(JSON.stringify({ event: 'web.built', out, ms: Math.round(performance.now() - start) }));
