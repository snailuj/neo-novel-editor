// Builds the folder the server serves to a phone's browser: Pocket's page, with the storage
// half of its bridge replaced by one over the server's API, the quick capture page and the waiting tray.
//   node tools/web-www.mjs [--out <dir>]      (npm run web; web/www by default)
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundles } from './targets.mjs';
import { buildCaptureWorker } from './web-capture-sw.mjs';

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

/** One piece of the desktop's page, from where it starts to where it ends, so there is no second copy to keep in step. */
function piece(html, from, to) {
  const parts = html.split(from);
  const end = parts.length === 2 ? parts[1].indexOf(to) : -1;
  if (end < 0) throw new Error(`index.html: expected one ${JSON.stringify(from)} and ${JSON.stringify(to)} after it`);
  return from + parts[1].slice(0, end) + to;
}

execFileSync(process.execPath, [path.join(root, 'scripts', 'pocket-www.js')], { stdio: 'pipe' });
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(path.join(root, 'pocket', 'www'), out, { recursive: true });

let index = await readFile(path.join(out, 'index.html'), 'utf8');
// what a home screen needs; the bar's colour is night's, and the bridge follows the theme from there
const HOME_SCREEN = `<title>Neohoard</title>
  <link rel="manifest" href="app.webmanifest" />
  <link rel="apple-touch-icon" href="icons/app-180.png" />
  <meta name="theme-color" content="#191919" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-title" content="Neohoard" />
  <meta name="apple-mobile-web-app-status-bar-style" content="default" />`;
index = edit(index, '<title>NEO Pocket</title>', HOME_SCREEN);
index = edit(index, '<h1>NEO</h1>', '<h1>Neohoard</h1>');
index = edit(index, '<link rel="stylesheet" href="pocket.css" />', '<link rel="stylesheet" href="pocket.css" />\n  <link rel="stylesheet" href="web.css" />');
// the command palette, first of those that listen for keys, as in index.html of the desktop app
index = edit(index, '<script src="i18n.js"></script>', '<script src="i18n.js"></script>\n  <script src="palette.js"></script>');
index = edit(index, '<script src="pocket-bridge.js"></script>', '<script src="web-shell.js"></script>\n  <script src="pocket-bridge.js"></script>\n  <script src="web-bridge.js"></script>');
// the Notes screen and the plugin that fills it, which Pocket's page does without
const desktop = await readFile(path.join(root, 'index.html'), 'utf8');
index = edit(index, '<h1>Neohoard</h1>', `<h1>Neohoard</h1>\n      ${piece(desktop, '<nav id="places"', '</nav>')}`);
const all = '<button type="button" id="notes-all"><span aria-hidden="true">&#8249;</span> <span data-back data-i18n>All notes</span><span data-back hidden></span></button>';
// a section of the plugin's stands over the list when its button at the foot is chosen, and "Go to"
// is Ctrl+O for a hand with no keyboard (src/web/notes-sections.ts)
const place = '<div id="notes-section" tabindex="-1" hidden></div>';
const tabs = `<nav id="notes-tabs" data-i18n-label="Notes, search and the librarian">
        <button type="button" data-section="" aria-current="page" data-i18n>Notes</button>
        <button type="button" data-section="search" data-i18n>Search</button>
        <button type="button" data-section="ripple" data-i18n>Ripple</button>
        <button type="button" id="notes-go" aria-haspopup="dialog" data-i18n>Go to</button>
      </nav>`;
const notes = [
  ['<h1>NEO</h1>', '<h1>Neohoard</h1>'],
  ['<div id="notes-foot"', `${place}\n      <div id="notes-foot"`],
  ['<div id="notes-edge"', `${tabs}\n      <div id="notes-edge"`],
  ['<main id="notes-page"', `${all}\n    <main id="notes-page"`],
].reduce((html, [at, now]) => edit(html, at, now), piece(desktop, '<div id="notes-view"', '</main>\n  </div>'));
index = edit(index, '<!-- ======================= FIRST RUN', `${notes}\n\n  <!-- ======================= FIRST RUN`);
index = edit(index, '<!-- Bottom bar', `${piece(desktop, '<aside id="split-column"', '</aside>')}\n\n    <!-- Bottom bar`);
const HOST = ['plugins.js', 'split-column.js', 'notes-screen.js'];
index = edit(index, '<script src="app/core.js"></script>', [...HOST, 'app/core.js'].map((file) => `<script src="${file}"></script>`).join('\n  '));
for (const file of HOST) await cp(path.join(root, file), path.join(out, file));
await writeFile(path.join(out, 'index.html'), index);
for (const file of ['web.css', 'capture.html', 'capture.css', 'waiting.html', 'waiting.css', 'app.webmanifest', 'capture.webmanifest', 'icons']) {
  await cp(path.join(root, 'web', file), path.join(out, file), { recursive: true });
}

await build({
  entryPoints: { 'web-shell': 'src/web/shell.ts', 'web-bridge': 'src/web/bridge.ts', capture: 'src/web/capture.ts', waiting: 'src/web/waiting.ts', palette: 'src/palette/window.ts' },
  absWorkingDir: root,
  outdir: out,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  alias: { 'node:crypto': './src/web/node-crypto.ts' },
  logLevel: 'warning',
});
const { entry, outfile, options } = bundles.find(({ name }) => name === 'renderer');
await build({ entryPoints: [entry], absWorkingDir: root, outfile: path.join(out, 'plugins', outfile), bundle: true, minify: true, logLevel: 'warning', ...options });
await cp(path.join(root, 'src/hoard/style.css'), path.join(out, 'plugins/hoard/style.css'));
await buildCaptureWorker(out);
console.log(JSON.stringify({ event: 'web.built', out, ms: Math.round(performance.now() - start) }));
