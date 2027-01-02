// Rule: what a manuscript's bytes become is decided in one place, from the bytes and the file's name
// alone, so the desktop and the browser make the same book of the same file.
import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { MANUSCRIPT_FILE, readManuscript } from '../../../src/store/manuscript-import.ts';

const bytes = (words: string) => new TextEncoder().encode(words);
const read = (name: string, data: Uint8Array) => readManuscript(name, data, JSZip) as Promise<any>;
const docx = async (body: string) => {
  const zip = new JSZip();
  zip.file('word/document.xml', `<w:document><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'uint8array' });
};
const para = (words: string, style = '') => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${words}</w:t></w:r></w:p>`;

test('a text file gives its title, its writer, its chapters, its scene breaks and its prologue', async () => {
  const got = await read('the salt road.md', bytes(['THE SALT ROAD', 'by Wren Ashby', '# Prologue', 'Before.', '# Low Water', 'A boat.', '* * *', 'Two boats.'].join('\n\n')));
  assert.deepEqual(got, {
    name: 'the salt road', title: 'THE SALT ROAD', author: 'Wren Ashby',
    chapters: [
      { title: '', paras: [{ text: 'Before.' }], role: 'prologue' },
      { title: 'Low Water', paras: [{ text: 'A boat.' }, { scene: true }, { text: 'Two boats.' }], role: null },
    ],
  });
});

test('a Word file gives its headings as chapters', async () => {
  const got = await read('tide.docx', await docx(para('The Quay', 'Heading1') + para('Rain &amp; wind.') + para('The Bar', 'Heading1') + para('Calm.')));
  assert.deepEqual(got.chapters.map((c: any) => [c.title, c.paras]), [['The Quay', [{ text: 'Rain & wind.' }]], ['The Bar', [{ text: 'Calm.' }]]]);
});

test('a script is handed on as it stands, without its byte order mark', async () => {
  assert.deepEqual(await read('a.fountain', bytes('\uFEFFINT. SHED - DAY\n')), { name: 'a', script: 'fountain', source: 'INT. SHED - DAY\n' });
});

test('a Word file with no document in it is refused, by the name it was asked as', async () => {
  const empty = await new JSZip().generateAsync({ type: 'uint8array' });
  await assert.rejects(readManuscript('x.docx', empty, JSZip, '/home/w/x.docx'), { message: 'Not a valid .docx: /home/w/x.docx' });
  await assert.rejects(read('x.docx', bytes('not a zip')));
});

test('the kinds of file that can be brought in', () => {
  assert.deepEqual(['a.docx', 'a.TXT', 'a.md', 'a.fountain', 'a.fdx'].filter((n) => !MANUSCRIPT_FILE.test(n)), []);
  assert.deepEqual(['a.png', 'a.doc', 'a.rtf', 'a.odt', 'docx', 'a.md.exe'].filter((n) => MANUSCRIPT_FILE.test(n)), []);
});
