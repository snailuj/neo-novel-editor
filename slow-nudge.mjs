// The background send of a store under test waits a minute, so that none runs beside the test's own.
import fs from 'node:fs';
const f = 'tests/unit/store/synced-store.test.ts', s = fs.readFileSync(f, 'utf8'); let n = 0;
fs.writeFileSync(f, s.replace(/createSync\(\{ ([^\n]*?) \}\)/g, (all, inside) => (inside.includes('nudgeDelayMs') ? all : (n++, `createSync({ ${inside}, nudgeDelayMs: 60_000 })`))));
console.log('changed', n);
