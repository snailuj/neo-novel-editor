// Stands in for node:crypto in the browser bundles (tools/web-www.mjs), so the sync client
// can name versions the way git does. crypto.subtle would do, but browsers offer it only on
// https and localhost, and the server is reached over plain http on the tailnet.

export interface Hash {
  update(data: string | Uint8Array): Hash;
  digest(encoding: 'hex'): string;
}

const rotate = (n: number, by: number) => (n << by) | (n >>> (32 - by));

export function createHash(algorithm: string): Hash {
  if (algorithm !== 'sha1') throw new Error(`no ${algorithm} in the browser bundle`);
  const parts: Uint8Array[] = [];
  const hash: Hash = {
    update(data) { parts.push(typeof data === 'string' ? new TextEncoder().encode(data) : data); return hash; },
    digest: () => sha1(parts),
  };
  return hash;
}

function sha1(parts: Uint8Array[]): string {
  const state = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  const padded = pad(parts);
  const words = new Int32Array(80);
  for (let at = 0; at < padded.byteLength; at += 64) block(state, padded, at, words);
  return [...state].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

/** The parts end to end, then a one bit, zeros, and the length in bits. */
function pad(parts: Uint8Array[]): DataView {
  const size = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(Math.ceil((size + 9) / 64) * 64);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  out[size] = 0x80;
  const view = new DataView(out.buffer);
  view.setBigUint64(out.byteLength - 8, BigInt(size) * 8n);
  return view;
}

function block(state: Int32Array, view: DataView, at: number, w: Int32Array): void {
  for (let i = 0; i < 16; i++) w[i] = view.getInt32(at + i * 4);
  for (let i = 16; i < 80; i++) w[i] = rotate(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
  let [a, b, c, d, e] = state;
  for (let i = 0; i < 80; i++) {
    const next = (rotate(a, 5) + mix(i, b, c, d) + e + w[i]) | 0;
    [e, d, c, b, a] = [d, c, rotate(b, 30), a, next];
  }
  state[0] += a; state[1] += b; state[2] += c; state[3] += d; state[4] += e;
}

function mix(i: number, b: number, c: number, d: number): number {
  if (i < 20) return ((b & c) | (~b & d)) + 0x5a827999;
  if (i < 40) return (b ^ c ^ d) + 0x6ed9eba1;
  if (i < 60) return ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc;
  return (b ^ c ^ d) + 0xca62c1d6;
}
