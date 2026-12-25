# Makes opDone print how long each job took, and wait up to 2 minutes for it.
p = 'tests/unit/server/ops-support.ts'
s = open(p, encoding='utf8').read()
old = "  for (let i = 0; i < 500; i++) {\n    const seen"
assert old in s
s = s.replace(old, "  const began = performance.now();\n  for (let i = 0; performance.now() - began < 120_000; i++) {\n    const seen")
s = s.replace("    if (seen.json.state !== 'running') return", "    if (seen.json.state !== 'running') console.log(`JOB ${channel} ${Math.round(performance.now() - began)} ms, ${i + 1} looks, ${seen.json.state}`);\n    if (seen.json.state !== 'running') return")
assert 'JOB' in s
open(p, 'w', encoding='utf8', newline='\n').write(s)
