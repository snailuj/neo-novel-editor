const { spawnSync } = require('node:child_process');
const r = spawnSync(require('electron'), ['scripts/refused-save-quit.e2e.js'], { env: { ...process.env, NEO_E2E_KEEP_CASE: process.argv[2] }, encoding: 'utf8', timeout: 60000 });
console.log(r.stdout, r.stderr, 'exit', r.status, r.signal);
