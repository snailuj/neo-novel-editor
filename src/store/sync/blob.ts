import { createHash } from 'node:crypto';

/** The git blob id of these bytes: the version the server gives a file (`git hash-object`). */
export function blobId(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}
