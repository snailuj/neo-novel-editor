// The same on a busy machine: several processes write a file the durable way, rename it into place, wait a little and delete it.
import fs from 'node:fs'; import path from 'node:path'; import { fork } from 'node:child_process';
const [root, me] = process.argv.slice(2);
if (me === undefined) { console.log(process.version, process.versions.uv); for (let i = 0; i < 6; i++) fork(process.argv[1], [root, String(i)]); }
else if (+me >= 4) { const end = Date.now() + 240000; const look = () => { for (let i = 0; i < 4; i++) { try { for (const n of fs.readdirSync(path.join(root, 'b' + i))) { try { fs.readFileSync(path.join(root, 'b' + i, n)); } catch { /* gone */ } } } catch { /* not there */ } } if (Date.now() < end) setImmediate(look); }; look(); }
else {
  const dir = path.join(root, 'b' + me); fs.mkdirSync(dir, { recursive: true }); const counts = {}, refused = {}; const end = Date.now() + 240000; let n = 0;
  const see = (f) => { let stat, id, read, listed; try { const s = fs.statSync(f, { bigint: true }); stat = 'ok'; id = `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`; } catch (e) { stat = e.code; } listed = fs.readdirSync(dir).includes(path.basename(f)); try { fs.readFileSync(f); read = 'ok'; } catch (e) { read = e.code; } return { stat, id, read, listed }; };
  while (Date.now() < end) { const f = path.join(dir, `f${n++}.html`), t = f + '.tmp'; try { const h = fs.openSync(t, 'w'); fs.writeSync(h, '<p>words</p>\n'.repeat(1 + n % 400)); fs.fsyncSync(h); fs.closeSync(h); fs.renameSync(t, f); } catch (e) { refused['write ' + e.code] = (refused['write ' + e.code] ?? 0) + 1; continue; }
    const was = see(f); if (n % 3) await new Promise((r) => setTimeout(r, n % 30));
    try { fs.rmSync(f, { force: true }); } catch (e) { refused['rm ' + e.code] = (refused['rm ' + e.code] ?? 0) + 1; continue; }
    const r = see(f); const k = `stat ${r.stat}${r.id ? (r.id === was.id ? ' as before' : ' OTHER') : ''}; listed ${r.listed}; read ${r.read}`; if (!counts[k] && r.stat !== 'ENOENT') { const from = Date.now(); let last; while (Date.now() - from < 2000) { last = see(f); if (last.stat === 'ENOENT') break; } console.log('first', k, 'gone after ms', Date.now() - from, was.id, r.id); } counts[k] = (counts[k] ?? 0) + 1; }
  console.log(me, 'files', n, JSON.stringify(counts), 'refused', JSON.stringify(refused));
}
