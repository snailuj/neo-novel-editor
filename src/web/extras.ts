// The calls Pocket answers with the phone's own tools, as a browser page can: exports download,
// and what only the desktop makes is said plainly.
import { encode } from './text.ts';

export interface Zip {
  file(path: string, content: string, options: { base64: boolean; compression: string }): unknown;
  generateAsync(options: { type: 'uint8array'; compression: string }): Promise<Uint8Array>;
}

export interface ExtraDeps {
  t(text: string): string;
  /** Shows a line on the page. */
  say(message: string): void;
  save(name: string, blob: Blob): void;
  zip(): Zip;
  post(path: string, init: RequestInit): Promise<unknown>;
}

interface Export {
  format: string;
  defaultName?: string;
  content?: string;
  base64?: boolean;
  zipEntries?: { path: string; content: string; base64?: boolean; store?: boolean }[];
}

const ZIPS: Record<string, string> = {
  epub: 'application/epub+zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
/** The server reads 8 KB of a report and no more. */
const LOG_BYTES = 8000;

async function zipped(zip: Zip, entries: NonNullable<Export['zipEntries']>): Promise<Uint8Array> {
  for (const e of entries) zip.file(e.path, e.content, { base64: Boolean(e.base64), compression: e.store ? 'STORE' : 'DEFLATE' });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

function fromBase64(content: string): Uint8Array {
  return Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
}

function report(message: string): string {
  let cut = message.slice(0, LOG_BYTES);
  while (encode(JSON.stringify({ message: cut })).length > LOG_BYTES) cut = cut.slice(0, Math.floor(cut.length * 0.8));
  return JSON.stringify({ message: cut });
}

export function extraCalls({ t, say, save, zip, post }: ExtraDeps) {
  // the app says its own line when the call returns; this one comes after it, and stands
  const after = (message: string) => { setTimeout(() => say(message), 0); };
  const onDesktop = (message: string) => async (): Promise<null> => { after(message); return null; };
  const pdfs = t('PDFs are made on the desktop. Nothing was saved.');

  return {
    async exportSave({ format, defaultName, content, base64, zipEntries }: Export): Promise<string | null> {
      if (format === 'pdf') { after(pdfs); return null; }
      const name = `${defaultName || 'book'}.${format}`;
      const data = zipEntries ? await zipped(zip(), zipEntries) : base64 ? fromBase64(content ?? '') : content ?? '';
      save(name, new Blob([data as BlobPart], { type: ZIPS[format] ?? (base64 ? 'application/octet-stream' : 'text/plain;charset=utf-8') }));
      return name;
    },
    printManuscript: onDesktop(pdfs),
    printPaperback: onDesktop(pdfs),
    async emailDraft(): Promise<{ ok: false }> {
      after(t('Email is on the desktop. Nothing was sent.'));
      return { ok: false };
    },
    appVersion: async (): Promise<string> => t('Neohoard in a browser'),
    /** Never into the library, and never a failure of its own. */
    async logError(message: unknown): Promise<void> {
      console.error(message);
      try {
        await post('/v1/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: report(String(message)) });
      } catch (err) {
        console.warn('the error could not be sent to the server', err);
      }
    },
  };
}
