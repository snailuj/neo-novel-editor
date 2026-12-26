// What Node sees of a file just deleted on Windows, with and without another program that holds it open.
import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
const dir = path.join(process.argv[2], 'm'); fs.mkdirSync(dir, { recursive: true });
console.log(process.version, process.versions.uv, dir);
const see = (f) => { const r = {}; try { const s = fs.statSync(f, { bigint: true }); r.stat = `ok size ${s.size}`; r.id = `${s.mtimeNs}:${s.ctimeNs}:${s.ino}`; } catch (e) { r.stat = e.code; } r.listed = fs.readdirSync(dir).includes(path.basename(f)); try { fs.readFileSync(f); r.read = 'ok'; } catch (e) { r.read = e.code; } return r; };
const tally = (counts, r, was) => { const k = `stat ${r.stat.replace(/\d+/, 'n')}${r.id ? (r.id === was.id ? ', same times and id' : ', OTHER times or id') : ''}; listed ${r.listed}; read ${r.read}`; counts[k] = (counts[k] ?? 0) + 1; };
const make = (f) => { fs.writeFileSync(f, 'words\n'.repeat(50)); return see(f); };
for (const [name, del] of [['unlinkSync', (f) => fs.unlinkSync(f)], ['rmSync', (f) => fs.rmSync(f)]]) {
  const counts = {}; const errs = {};
  for (let i = 0; i < 4000; i++) { const f = path.join(dir, `a${i}.html`); const was = make(f); try { del(f); } catch (e) { errs[e.code] = (errs[e.code] ?? 0) + 1; continue; } tally(counts, see(f), was); }
  console.log('nobody holds it,', name, JSON.stringify(counts), 'refused', JSON.stringify(errs));
}
for (const share of ['ReadWrite, Delete', 'ReadWrite', 'Read, Delete']) {
  const f = path.join(dir, `h${share.replace(/\W/g, '')}.html`); const was = make(f);
  const p = spawn('powershell', ['-NoProfile', '-Command', `$h=[IO.File]::Open('${f}','Open','Read','${share}'); 'open'; Start-Sleep -Seconds 3; $h.Close(); 'closed'`]);
  await new Promise((r) => p.stdout.on('data', (d) => { if (/open/.test(d)) r(); }));
  let err = 'deleted'; try { fs.unlinkSync(f); } catch (e) { err = e.code; }
  const counts = {}; for (let i = 0; i < 20; i++) tally(counts, see(f), was);
  console.log(`held open with share "${share}": ${err};`, JSON.stringify(counts));
  await new Promise((r) => p.on('exit', r)); console.log('   after it closed:', JSON.stringify(see(f)));
}
// memory-mapped by another program, as a scanner may do
{ const f = path.join(dir, 'mapped.html'); const was = make(f);
  const p = spawn('powershell', ['-NoProfile', '-Command', `$s=[IO.File]::Open('${f}','Open','Read','ReadWrite, Delete'); $m=[IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile($s,$null,0,'Read',$null,'None',$false); $v=$m.CreateViewAccessor(0,0,'Read'); 'open'; Start-Sleep -Seconds 3; $v.Dispose(); $m.Dispose(); $s.Close()`]);
  p.stderr.on('data', (d) => console.log(String(d).slice(0, 300)));
  await new Promise((r) => { p.stdout.on('data', (d) => { if (/open/.test(d)) r(); }); p.on('exit', r); });
  let err = 'deleted'; try { fs.unlinkSync(f); } catch (e) { err = e.code; } const counts = {}; for (let i = 0; i < 20; i++) tally(counts, see(f), was); console.log('mapped by another program:', err, JSON.stringify(counts)); await new Promise((r) => (p.exitCode !== null ? r() : p.on('exit', r))); }
