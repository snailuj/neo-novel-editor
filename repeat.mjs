// Runs the tests about kept copies again and again, four at a time.
import { spawn } from 'node:child_process';
const end = Date.now() + 13 * 60000; let runs = 0; const bad = {}; const pattern = "Unsaved/ copy";
const one = () => new Promise((done) => { const c = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern', pattern, 'tests/unit/store/synced-store.test.ts']); let out = ''; c.stdout.on('data', (d) => { out += d; }); c.on('exit', () => { runs++; const lines = out.split('\n'); lines.forEach((l, i) => { if (/^not ok/.test(l)) { const why = (lines.slice(i, i + 12).find((x) => /error:/.test(x)) ?? '').trim(); const k = l.replace(/^not ok \d+ - /, '') + ' | ' + why; bad[k] = (bad[k] ?? 0) + 1; } }); done(); }); });
await Promise.all(Array.from({ length: 4 }, async () => { while (Date.now() < end) await one(); }));
console.log('RUNS', runs, 'FAILED', JSON.stringify(bad, null, 1));
