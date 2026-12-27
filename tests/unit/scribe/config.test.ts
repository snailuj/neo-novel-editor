import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { ConfigError, parseConfig } from '../../../src/scribe/config.ts';
import { logged } from './support.ts';

let root: string;
let log: ReturnType<typeof logged>;
beforeEach(async () => {
  log = logged();
  root = await mkdtemp(path.join(tmpdir(), 'scribe-config-'));
  await mkdir(path.join(root, 'drop'));
  await mkdir(path.join(root, 'store'));
  await writeFile(path.join(root, 'model.bin'), 'not a real model');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const at = (name: string) => path.join(root, name);
const usual = () => ['--drop', at('drop'), '--store', at('store'), '--model', at('model.bin')];

test('the three required options give a config with the defaults', async () => {
  const config = await parseConfig(usual(), log.log);
  assert.deepEqual(config, {
    drop: at('drop'), store: at('store'), model: at('model.bin'),
    whisper: { program: 'whisper-cli', lead: [] }, ffmpeg: { program: 'ffmpeg', lead: [] },
    claude: null, claudeModel: 'sonnet', hint: null, language: 'en', threads: null, vadModel: null, everySeconds: 60, once: false,
  });
});

test('claude is used only when its path is given, and may be a bare name', async () => {
  assert.deepEqual((await parseConfig([...usual(), '--claude', 'claude'], log.log)).claude, { program: 'claude', lead: [] });
  await writeFile(at('claude.exe'), 'x');
  const config = await parseConfig([...usual(), '--claude', at('claude.exe'), '--claude-model', 'claude-opus-4'], log.log);
  assert.deepEqual([config.claude, config.claudeModel], [{ program: at('claude.exe'), lead: [] }, 'claude-opus-4']);
  assert.equal((await parseConfig([...usual(), '--claude-model', 'opus'], log.log)).claude, null);
});

test('every option is read', async () => {
  for (const file of ['w', 'fm', 'vad.bin']) await writeFile(at(file), 'x');
  await writeFile(at('hint.txt'), '  Names: Oriel Vantablum,\r\nKessendry.  \n');
  const config = await parseConfig([
    ...usual(), '--whisper', at('w'), '--ffmpeg', at('fm'), '--hint-file', at('hint.txt'),
    '--language', 'mi', '--threads', '3', '--vad-model', at('vad.bin'), '--every', '15', '--once',
  ], log.log);
  assert.equal(config.whisper.program, at('w'));
  assert.equal(config.ffmpeg.program, at('fm'));
  assert.equal(config.hint, 'Names: Oriel Vantablum, Kessendry.');
  assert.equal(config.language, 'mi');
  assert.equal(config.threads, 3);
  assert.equal(config.vadModel, at('vad.bin'));
  assert.equal(config.everySeconds, 15);
  assert.equal(config.once, true);
});

const refuses = async (argv: string[], message: RegExp) => {
  await assert.rejects(parseConfig(argv, log.log), (e: unknown) => {
    assert.ok(e instanceof ConfigError, `a ConfigError, not ${String(e)}`);
    assert.match(e.message, message);
    return true;
  });
};

test('a missing required option is refused', async () => {
  await refuses(['--store', at('store'), '--model', at('model.bin')], /--drop/);
  await refuses(['--drop', at('drop'), '--model', at('model.bin')], /--store/);
  await refuses(['--drop', at('drop'), '--store', at('store')], /--model/);
});

test('a missing folder or file is refused', async () => {
  const swap = (flag: string, value: string) => { const argv = usual(); argv[argv.indexOf(flag) + 1] = value; return argv; };
  await refuses(swap('--drop', at('nowhere')), /--drop .*folder/);
  await refuses(swap('--store', at('nowhere')), /--store .*folder/);
  await refuses(swap('--drop', at('model.bin')), /--drop .*folder/);
  await refuses(swap('--model', at('nowhere')), /--model .*file/);
  await refuses(swap('--model', at('drop')), /--model .*file/);
  for (const flag of ['--whisper', '--ffmpeg', '--claude', '--hint-file', '--vad-model']) {
    await refuses([...usual(), flag, at('nowhere')], new RegExp(`${flag} .*file`));
  }
});

test('a store inside the drop folder, or the reverse, is refused', async () => {
  await mkdir(at('drop/inside'));
  await mkdir(at('store/inside'));
  const pair = (drop: string, store: string) => ['--drop', at(drop), '--store', at(store), '--model', at('model.bin')];
  await refuses(pair('drop', 'drop/inside'), /inside/);
  await refuses(pair('store/inside', 'store'), /inside/);
  await refuses(pair('drop', 'drop'), /inside/);
  // a folder that only shares a prefix is beside it, not inside it
  await mkdir(at('drop-store'));
  await parseConfig(pair('drop', 'drop-store'), log.log);
});

test('a store reached through a link into the drop folder is refused', async (t) => {
  await mkdir(at('drop/inside'));
  try {
    await symlink(at('drop/inside'), at('linked'), 'junction');
  } catch (e) {
    t.skip(`links cannot be made here: ${(e as NodeJS.ErrnoException).code}`);
    return;
  }
  await refuses(['--drop', at('drop'), '--store', at('linked'), '--model', at('model.bin')], /inside/);
});

test('a drop folder whose real path cannot be told is used by the path given, with a warning', async () => {
  const real = fs.promises.realpath as (file: string) => Promise<string>;
  mock.method(fs.promises, 'realpath', async (file: string) => {
    if (file.startsWith(at('drop'))) throw Object.assign(new Error(`EISDIR: illegal operation, realpath '${file}'`), { code: 'EISDIR', syscall: 'realpath' });
    return real(file);
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await parseConfig(usual(), log.log)).drop, at('drop'));
    const [line] = log.lines.map((l) => JSON.parse(l));
    assert.deepEqual([log.lines.length, line.level, line.msg, line.error], [1, 'warn', 'drop.no-real-path', 'EISDIR (realpath)']);
    await mkdir(at('drop/inside'));
    await refuses(['--drop', at('drop'), '--store', at('drop/inside'), '--model', at('model.bin')], /inside/);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  log = logged();
  await parseConfig(usual(), log.log);
  assert.deepEqual(log.lines, [], 'no warning where the real path is told');
});

test('numbers that are not whole and positive, and unknown options, are refused', async () => {
  for (const bad of ['0', '-1', '1.5', 'soon', '']) {
    await refuses([...usual(), `--every=${bad}`], /--every/);
    await refuses([...usual(), `--threads=${bad}`], /--threads/);
  }
  await refuses([...usual(), '--verbose'], /verbose/);
  await refuses([...usual(), 'stray'], /stray/);
});
