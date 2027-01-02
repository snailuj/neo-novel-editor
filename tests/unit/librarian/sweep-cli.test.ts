// Rule: `tasks sweep` puts each new tag's task under New, dated today and from its note, then
// cards the tag's removal, and changes no other byte. Run again, after whatever the writer
// did with the card, or after a run cut short, it adds no task twice and no card twice.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTaskDeps } from '../../../src/librarian/cli-tasks.ts';
import { writeAtomic } from '../../../src/librarian/vault-fs.ts';
import { BACKLOG, BOX, TICKED, backlog, doneNote, li, parent } from './tasks-support.ts';
import { OPEN, page, settled, sweepVault, taskLines } from './sweep-support.ts';

const SHED = 'inbox/Shed Jobs.html';
const note = page('<h1>Shed</h1>', '<p>Oil the gate #todo</p>', '<p>Rain.</p>');
const ADDED = 'added:2027-03-05 from:shed-jobs';
const idIn = (out: string) => out.split(' ')[0]!;

test('a new tag is a task under New, its tag carded, and one line says so', (t) => {
  const v = sweepVault(t, { [SHED]: note }, backlog({ New: [li('Buy twine', 'k4k4k')] }));
  const got = v.sweep();
  assert.equal(got.code, 0, got.err);
  assert.match(got.out, /^[a-z0-9]{5} Oil the gate \[inbox\/Shed Jobs\.html\]\n$/);
  assert.deepEqual(taskLines(v.tasks()).slice(0, 4), ['<ul>', `<li>${BOX} Buy twine <code>k4k4k</code></li>`, `<li>${BOX} Oil the gate <code>${ADDED} ID</code></li>`, '</ul>']);
  assert.equal(v.tasks().includes(`${ADDED} ${idIn(got.out)}<`), true);
  assert.equal(v.read(SHED), page('<h1>Shed</h1>', `<p>Oil the gate${OPEN} #todo--}</p>`, '<p>Rain.</p>'));
});

test('the items of a headed list are tasks, and their sub-items sub-tasks', (t) => {
  const list = ['<h2>Errands #todo</h2>', '<ul>', `<li>${BOX} Paint shop`, '<ul>', '<li>enamel</li>', `<li>${TICKED} primer</li>`, '</ul></li>', `<li>${TICKED} stakes</li>`, '<li>twine</li>', '</ul>'];
  const v = sweepVault(t, { [SHED]: page(...list) });
  const got = v.sweep();
  assert.deepEqual(got.out.replace(/^( *)[a-z0-9]{5} /gm, '$1'), 'Paint shop [inbox/Shed Jobs.html]\n  enamel [inbox/Shed Jobs.html]\ntwine [inbox/Shed Jobs.html]\n');
  assert.deepEqual(taskLines(v.tasks()).slice(0, 7), ['<ul>', `<li>${BOX} Paint shop <code>${ADDED} ID</code>`, '<ul>', `<li>${BOX} enamel <code>${ADDED} ID</code></li>`,
    '</ul></li>', `<li>${BOX} twine <code>${ADDED} ID</code></li>`, '</ul>']);
  assert.equal(new Set([...v.tasks().matchAll(/ ([a-z0-9]{5})<\/code>/g)].map((m) => m[1])).size, 3);
});

test('the same item under two parents is two tasks, and two notes alike make one each', (t) => {
  const twice = page('<p>Errands #todo</p>', '<ul>', '<li>Paint shop', '<ul>', '<li>brush</li>', '</ul></li>', '<li>Market', '<ul>', '<li>brush</li>', '</ul></li>', '</ul>');
  const v = sweepVault(t, { [SHED]: twice, 'lore/Ferry.html': page('<p>#todo Paint shop</p>') });
  v.sweep();
  assert.equal(v.tasks().match(/> brush </g)?.length, 2);
  assert.equal(v.tasks().match(/> Paint shop </g)?.length, 2);
  assert.match(v.tasks(), /from:ferry /);
  const was = v.all();
  assert.deepEqual([v.sweep().out, v.all()], ['', was]);
});

test('two tags with the same words in one note are one task and two cards', (t) => {
  const v = sweepVault(t, { [SHED]: page('<p>Oil the gate #todo</p>', '<p>oil the Gate #todo</p>') });
  assert.equal(v.sweep().out.split('\n').length, 2);
  assert.equal(v.read(SHED), page(`<p>Oil the gate${OPEN} #todo--}</p>`, `<p>oil the Gate${OPEN} #todo--}</p>`));
});

for (const verdict of ['accept', 'decline'] as const) {
  test(`after the writer's ${verdict}, another run adds nothing and no card`, (t) => {
    const v = sweepVault(t, { [SHED]: note });
    v.sweep();
    v.write(SHED, settled(v.read(SHED), verdict));
    assert.equal(v.read(SHED), verdict === 'decline' ? note : page('<h1>Shed</h1>', '<p>Oil the gate</p>', '<p>Rain.</p>'));
    const was = v.all();
    const got = v.sweep();
    assert.deepEqual([got.code, got.out, v.all()], [0, '', was]);
  });
}

test('a declined tag stays known when its task is done and filed, or retired', (t) => {
  for (const close of ['done', 'retire']) {
    const v = sweepVault(t, { [SHED]: note });
    const id = idIn(v.sweep().out);
    v.write(SHED, note);
    assert.equal(v.run(close, id).code, 0);
    if (close === 'done') assert.equal(v.run('file').code, 0);
    assert.match(v.done(), /Oil the gate/);
    const was = v.all();
    assert.deepEqual([v.sweep().out, v.all()], ['', was], close);
  }
});

test('a tag whose words the writer changed since is a new task and gets a card', (t) => {
  const v = sweepVault(t, { [SHED]: note });
  v.sweep();
  v.write(SHED, note.replace('Oil the gate', 'Oil the front gate'));
  assert.match(v.sweep().out, /Oil the front gate/);
  assert.match(v.read(SHED), /front gate\{author/);
  assert.equal(v.tasks().match(/from:shed-jobs/g)?.length, 2);
});

test('a run that dies between the task and the card leaves only the card to add', (t) => {
  const clean = sweepVault(t, { [SHED]: note });
  clean.sweep();
  const v = sweepVault(t, { [SHED]: note });
  const cut = v.sweepFailing(2);
  assert.equal(cut.code, 3, cut.err);
  assert.equal(v.read(SHED), note);
  assert.match(v.tasks(), /Oil the gate/);
  const got = v.sweep();
  assert.deepEqual([got.code, got.out], [0, '']);
  assert.deepEqual(v.all(), clean.all());
});

test('a run that dies once the card is written adds no second card', (t) => {
  const clean = sweepVault(t, { [SHED]: note });
  clean.sweep();
  const v = sweepVault(t, { [SHED]: note });
  assert.equal(v.sweepFailing(3).code, 3);
  assert.equal(v.read(SHED), clean.read(SHED));
  assert.deepEqual([v.sweep().out, v.all()], ['', clean.all()]);
  // and the writer may then decline it for good
  v.write(SHED, note);
  assert.deepEqual([v.sweep().out, v.read(SHED)], ['', note]);
});

test('a run that dies at any write, run again, ends as a run that did not', (t) => {
  const files = { [SHED]: note, 'lore/Ferry.html': page('<p>#todo name the ferry</p>') };
  const clean = sweepVault(t, files);
  assert.equal(clean.sweep().code, 0);
  let died = 0;
  for (let nth = 1; nth <= 5; nth++) {
    const v = sweepVault(t, files);
    died += Number(v.sweepFailing(nth).code === 3);
    assert.equal(v.sweep().code, 0);
    assert.deepEqual(v.all(), clean.all(), `write ${nth}`);
  }
  assert.equal(died, 4);
});

test('a note that cannot take a card is swept, left as it is, and reported once', (t) => {
  const bold = page('<p><em>Oil the #to</em>do gate</p>');
  const markdown = '# Shed\n\nOil the latch #todo\n';
  const v = sweepVault(t, { [SHED]: bold, 'projects/Latch.md': markdown });
  const got = v.sweep();
  assert.match(got.out, /^[a-z0-9]{5} Oil the gate \[inbox\/Shed Jobs\.html; tag left: a card there would cut formatting or a link\]$/m);
  assert.match(got.out, /^[a-z0-9]{5} Oil the latch \[projects\/Latch\.md; tag left: not a web page\]$/m);
  assert.deepEqual([v.read(SHED), v.read('projects/Latch.md')], [bold, markdown]);
  assert.doesNotMatch(v.tasks(), /card:/);
  const was = v.all();
  assert.deepEqual([v.sweep().out, v.all()], ['', was]);
});

test('the sweep looks where notes are, and passes by what is not one', (t) => {
  const asks = (word: string) => page(`<p>#todo ${word}</p>`);
  const v = sweepVault(t, {
    'inbox/a.html': asks('inbox'), 'lore/b.html': asks('lore'), 'projects/deep/c.html': asks('projects'),
    'sources/d.html': asks('sources'), 'writing/e.html': asks('writing'), 'INDEX.html': asks('index'),
    'writing/f.md': '- [ ] #todo markdown\n',
    'wiki/g.html': asks('wiki'), 'h.html': asks('root'), 'CLAUDE.md': '#todo rules\n',
    'Conflicts/inbox/a.html': asks('conflict'), 'Unsaved/i.html': asks('unsaved'), 'templates/j.html': asks('template'),
    'inbox/_k.html': asks('underscore'), 'inbox/.l.html': asks('dot'), 'sources/_originals/m.html': asks('original'),
    'projects/templates/n.html': asks('nested template'), '_deprecated/o.html': asks('old'),
  });
  v.put(BACKLOG, backlog({ New: [li('buy #todo twine', 'k4k4k')] }));
  const got = v.sweep();
  const found = got.out.split('\n').filter(Boolean).map((l) => l.replace(/^\S+ (.*) \[.*$/, '$1')).sort();
  assert.deepEqual(found, ['inbox', 'index', 'lore', 'markdown', 'projects', 'sources', 'writing']);
});

test('a note is named in from: with plain letters, which the vault\'s gate can read', (t) => {
  const v = sweepVault(t, {
    'inbox/Café Ünder_2.html': page('<p>#todo oil</p>'), 'inbox/Ærø.html': page('<p>#todo wax</p>'), 'inbox/日記.html': page('<p>#todo ink</p>'),
  });
  v.sweep();
  assert.deepEqual(v.tasks().match(/from:\S+/g)?.sort(), ['from:cafe-under-2', 'from:note', 'from:r']);
});

test('a note line that quotes a tail still owed its card is left as it is', (t) => {
  const quoted = '<li>Seen <code>card:owed from:shed-jobs a1b2c</code></li>';
  const v = sweepVault(t, { [SHED]: note }, backlog({ Hands: [quoted] }));
  assert.equal(v.sweep().code, 0);
  assert.ok(v.tasks().includes(quoted), v.tasks());
});

test('the task notes are never swept, also when the command keeps its tasks elsewhere', (t) => {
  const asks = (id: string, word: string) => li(`buy ${word} #todo`, id);
  const v = sweepVault(t, {
    'projects/Other Open.html': backlog({ New: [asks('n6n6n', 'glue')] }),
    'projects/Other Done.html': doneNote({ Done: [asks('p7p7p', 'tape')] }),
    'projects/c.html': page('<p>#todo string</p>'),
  }, backlog({ New: [asks('k4k4k', 'twine')] }), doneNote({ Done: [asks('m5m5m', 'wax')] }));
  const got = v.sweep('--tasks', 'projects/Other Open.html', '--tasks-done', 'projects/Other Done.html', '--dry-run');
  assert.deepEqual([got.code, got.out], [0, '----- string [projects/c.html]\n']);
});

test('--only takes a note or a folder, and one that is not there is refused', (t) => {
  const v = sweepVault(t, { 'inbox/a.html': page('<p>#todo one</p>'), 'inbox/b.html': page('<p>#todo two</p>'), 'lore/c.html': page('<p>#todo three</p>') });
  assert.match(v.sweep('--only', 'inbox/b.html').out, /^\S+ two \[inbox\/b\.html\]\n$/);
  assert.match(v.sweep('--only', 'inbox').out, /^\S+ one \[inbox\/a\.html\]\n$/);
  const got = v.sweep('--only', 'inbox/none.html');
  assert.deepEqual([got.code, got.out], [1, 'inbox/none.html is no file or folder in the library.\n']);
});

test('--dry-run says what would be added and writes nothing', (t) => {
  const v = sweepVault(t, { [SHED]: note }, backlog({ New: [li('Buy twine')] }));
  const was = v.all();
  const got = v.sweep('--dry-run');
  assert.deepEqual([got.code, got.out, v.all()], [0, '----- Oil the gate [inbox/Shed Jobs.html]\n', was]);
});

test('--json gives each task in its parts', (t) => {
  const v = sweepVault(t, { [SHED]: page('<p>Errands #todo</p>', '<ul>', '<li>Paint shop', '<ul>', '<li>enamel</li>', '</ul></li>', '</ul>') });
  const got = JSON.parse(v.sweep('--json').out);
  const [top, sub] = got.added;
  assert.deepEqual(got, {
    ok: true, unread: 0, idsGiven: 0,
    added: [
      { id: top.id, words: 'Paint shop', note: SHED, from: 'shed-jobs', parent: null, tagLeft: null },
      { id: sub.id, words: 'enamel', note: SHED, from: 'shed-jobs', parent: top.id, tagLeft: null },
    ],
  });
  assert.match(top.id, /^[a-z0-9]{5}$/);
  assert.deepEqual(JSON.parse(v.sweep('--json').out), { ok: true, unread: 0, idsGiven: 0, added: [] });
});

test('nothing to sweep says nothing and touches nothing, a task with no ID included', (t) => {
  const v = sweepVault(t, { [SHED]: page('<p>Rain.</p>') }, backlog({ New: [li('Buy twine')] }));
  const was = v.all();
  assert.deepEqual([v.sweep().out, v.all()], ['', was]);
});

test('a sweep that adds gives a typed task its ID and says so, and keeps sub-tasks of the backlog', (t) => {
  const v = sweepVault(t, { [SHED]: note }, backlog({ New: parent('Fete', 'zz9pa', [li('Bunting')]) }));
  assert.match(v.sweep().out, /\nGave 1 task an ID\.\n$/);
});

test('a note that does not read is counted, and the rest are swept', (t) => {
  const bad = Buffer.from([0x3c, 0x70, 0x3e, 0xff, 0x23, 0x74, 0x6f, 0x64, 0x6f]);
  const v = sweepVault(t, { 'inbox/a.html': bad, 'inbox/b.html': note });
  const got = v.sweep('--json');
  assert.equal(got.code, 0, got.err);
  assert.equal(JSON.parse(got.out).unread, 1);
  assert.equal(JSON.parse(got.out).added.length, 1);
  assert.match(got.err, /inbox\/a\.html/);
});

test('a backlog with no New heading refuses, and nothing is written', (t) => {
  const v = sweepVault(t, { [SHED]: note }, backlog().replace('<h2>New</h2>', '<h2>Soon</h2>'));
  const was = v.all();
  assert.equal(v.sweep().code, 1);
  assert.deepEqual(v.all(), was);
});

test('a note the writer changed while the sweep ran keeps their words, and gets its card next time', (t) => {
  const v = sweepVault(t, { [SHED]: note });
  const typed = note.replace('<p>Rain.</p>', '<p>Rain, then sun.</p>');
  const before = setTaskDeps({
    write: (root, rel, text) => {
      writeAtomic(root, rel, text);
      if (rel === BACKLOG) v.write(SHED, typed);
    },
  });
  const got = v.sweep();
  setTaskDeps(before);
  assert.deepEqual([got.code, v.read(SHED)], [0, typed]);
  assert.match(v.tasks(), /card:owed/);
  assert.deepEqual([v.sweep().out, v.read(SHED)], ['', typed.replace(' #todo', `${OPEN} #todo--}`)]);
  assert.doesNotMatch(v.tasks(), /card:/);
});

test('the owed-card mark is a part of the tail, and no listing shows it', (t) => {
  const v = sweepVault(t, { [SHED]: note });
  const before = setTaskDeps({
    write: (root, rel, text) => {
      writeAtomic(root, rel, text);
      if (rel === BACKLOG) v.write(SHED, note.replace('Rain.', 'Sun.'));
    },
  });
  v.sweep();
  setTaskDeps(before);
  assert.match(v.tasks(), /<code>card:owed added:2027-03-05 from:shed-jobs [a-z0-9]{5}<\/code>/);
  assert.match(v.run('list').out, /^[a-z0-9]{5} Oil the gate \[added:2027-03-05 from:shed-jobs\]\n$/);
  const [row] = JSON.parse(v.run('list', '--json').out).tasks;
  assert.deepEqual([row.words, row.added, row.from, row.roles, row.tags], ['Oil the gate', '2027-03-05', 'shed-jobs', [], []]);
  assert.doesNotMatch(v.run('list', '--json').out, /owed/);
});

test('a Markdown note\'s code, comments, properties and ticked tasks ask for nothing', (t) => {
  const markdown = ['---', 'topic: "#todo props"', '---', '`type #todo inline`', '```', '#todo fenced', '```', '<!-- #todo hidden -->', '- [x] #todo ticked', '- [ ] water the fern #todo', ''].join('\n');
  const v = sweepVault(t, { 'projects/Fern.md': markdown });
  assert.match(v.sweep().out, /^\S+ water the fern \[projects\/Fern\.md; tag left: not a web page\]\n$/);
});

test('a run with nothing new says nothing on either stream', (t) => {
  const v = sweepVault(t, { [SHED]: note });
  v.sweep();
  assert.deepEqual(v.sweep(), { code: 0, out: '', err: '' });
});

test('a typed link and the same link made are the same words, whichever side holds which', (t) => {
  const typed = page('<p>water the [[Fern|green fern]] #todo</p>', '<p>feed [[Moss#Damp]] #todo</p>');
  const made = page('<p>water the <a href="../lore/Fern.html">green fern</a> #todo</p>', '<p>feed <a href="../lore/Moss.html#Damp">Moss#Damp</a> #todo</p>');
  const v = sweepVault(t, { [SHED]: typed });
  v.sweep();
  // the cards declined and the note's links made since
  v.put(SHED, made);
  assert.deepEqual([v.sweep().out, v.read(SHED)], ['', made]);

  const other = sweepVault(t, { [SHED]: made });
  other.sweep();
  const tasks = other.read(BACKLOG).replace('green fern', '[[Fern|green fern]]').replace('Moss#Damp', '[[Moss#Damp]]');
  other.put(BACKLOG, tasks);
  other.put(SHED, made);
  assert.deepEqual([other.sweep().out, other.read(SHED), other.read(BACKLOG)], ['', made, tasks]);
});
