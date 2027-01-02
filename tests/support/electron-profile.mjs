import { _electron as electron } from '@playwright/test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = fileURLToPath(new URL('../..', import.meta.url));
// node_modules' Electron: requiring the package returns the path of its binary.
const electronPath = createRequire(import.meta.url)('electron');
// The module the main script isolates with; the variables it sets are set at launch too.
const isolation = createRequire(import.meta.url)('../../scripts/isolate-test-app.js');

// A first-run-complete library with one shelf. outlineView 'list' and hintShown
// keep the Outline cards and the first-run hint out of the way of the tests.
export async function seedLibrary(profile) {
  const library = path.join(profile, 'documents', 'NEO Library');
  await mkdir(library, { recursive: true });
  await writeFile(path.join(library, 'library.json'), JSON.stringify({
    firstRunDone: true,
    authorName: 'Test author',
    penNames: [],
    pageTheme: 'night',
    outlineView: 'list',
    hintShown: true,
    shelves: [{ id: 'shelf-1', name: 'Synthetic shelf', bookIds: [] }],
  }));
}

// Longer than any close takes on a busy machine, and well under the 45 s a test has.
const CLOSE_MS = 15_000;

/** Closes the app. One that does not close is killed and named, so that it fails its own test and not the whole run. */
async function closeApp(app) {
  const child = app.process();
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, CLOSE_MS, 'late'); });
  try {
    if (await Promise.race([app.close(), late]) !== 'late') return;
  } finally { clearTimeout(timer); }
  child.kill('SIGKILL');
  throw new Error(`the app did not close within ${CLOSE_MS / 1000} s, and was killed`);
}

export async function launchProfile(existingProfile, options = {}) {
  const profile = existingProfile ?? await mkdtemp(path.join(tmpdir(), 'neo-test-'));
  let app;
  try {
    if (!existingProfile) await seedLibrary(profile);
    const startedAt = performance.now();
    // Not the developer's NEO_* settings (NEO_PLUGIN_DIRS would load their plugins), only the harness's own.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('NEO_')));
    Object.assign(env, { NEO_TEST_PROFILE: profile, NEO_TEST_VISIBLE: options.visible === true ? '1' : '0', ...(options.server ? { NEO_SERVER: options.server } : {}), ...(options.userAgent ? { NEO_TEST_USER_AGENT: options.userAgent } : {}) });
    // options.env: what a spec sets on purpose, such as NEO_PLUGIN_DIRS to load fixture plugins
    Object.assign(env, options.env);
    delete env.ELECTRON_RUN_AS_NODE;
    // Where a child process, Chromium or a library looks for the user's folders: the profile's own,
    // from the first moment, before the main script isolates the rest.
    const folders = isolation.variables(profile);
    for (const dir of new Set(Object.values(folders))) await mkdir(dir, { recursive: true });
    Object.assign(env, folders);
    app = await electron.launch({
      executablePath: electronPath,
      args: [options.main ?? 'tests/support/electron-main.cjs'],
      cwd: appRoot,
      env,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.neo && document.readyState === 'complete' && typeof openBook === 'function');
    console.log(JSON.stringify({ testProfile: profile, startupMs: performance.now() - startedAt }));
    return { app, page, profile, async close({ remove = true } = {}) {
      await closeApp(app);
      if (remove) await rm(profile, { recursive: true, force: true });
    } };
  } catch (error) {
    try {
      if (app) await closeApp(app);
      if (!existingProfile) await rm(profile, { recursive: true, force: true });
    } catch (cleanupError) {
      console.warn(JSON.stringify({ event: 'test.profile-cleanup-refused', profile, message: cleanupError.message }));
    }
    throw error;
  }
}

// `extra` goes into book.json, for example { format: 'screenplay' } for a script
export async function seedBook(page, html = '<p>Synthetic Māia &amp; A😀é.</p>', extra = {}) {
  return page.evaluate(async ({ content, extra }) => {
    const meta = await neo.createBook({ title: 'Synthetic book', author: 'Test author' });
    Object.assign(meta, extra);
    meta.chapterOrder = ['chapter-synthetic'];
    await neo.writeBookMeta(meta.id, meta);
    await neo.writeChapter(meta.id, 'chapter-synthetic', content);
    const lib = await neo.readLibrary();
    lib.firstRunDone = true;
    lib.shelves[0].bookIds.push(meta.id);
    await neo.writeLibrary(lib);
    await openBook(meta.id);
    return meta.id;
  }, { content: html, extra });
}
