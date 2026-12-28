// The stamp a run puts in a region's closing marker: the first letters of the SHA-256 of the
// block it wrote, line ends as \n. A table whose stamp is its own holds no edit, so whoever
// changes a cell for its note, in a run or in a window, stamps it again. Node's hash is not to be
// had in a window, and the browser's own answers later and only on https, so this is one of its
// own. Pure.
const PRIMES = primes(64);
/** The first 32 bits of what stands behind the point in the root of a prime. */
const part = (root: number) => ((root - Math.floor(root)) * 2 ** 32) | 0;
const START = PRIMES.slice(0, 8).map((n) => part(Math.sqrt(n)));
const ROUND = PRIMES.map((n) => part(Math.cbrt(n)));

function primes(count: number): number[] {
  const out: number[] = [];
  for (let n = 2; out.length < count; n++) if (out.every((p) => n % p)) out.push(n);
  return out;
}

const turn = (n: number, by: number) => (n >>> by) | (n << (32 - by));

/** The bytes, then a one bit, zeros, and the length in bits. */
function padded(bytes: Uint8Array): DataView {
  const view = new DataView(new ArrayBuffer(Math.ceil((bytes.length + 9) / 64) * 64));
  new Uint8Array(view.buffer).set(bytes);
  view.setUint8(bytes.length, 0x80);
  view.setBigUint64(view.byteLength - 8, BigInt(bytes.length) * 8n);
  return view;
}

function take(state: Int32Array, view: DataView, at: number, words: Int32Array): void {
  for (let i = 0; i < 16; i++) words[i] = view.getInt32(at + i * 4);
  for (let i = 16; i < 64; i++) {
    const [a, b] = [words[i - 15]!, words[i - 2]!];
    words[i] = words[i - 16]! + words[i - 7]! + (turn(a, 7) ^ turn(a, 18) ^ (a >>> 3)) + (turn(b, 17) ^ turn(b, 19) ^ (b >>> 10));
  }
  let [a, b, c, d, e, f, g, h] = state as unknown as [number, number, number, number, number, number, number, number];
  for (let i = 0; i < 64; i++) {
    const one = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + ROUND[i]! + words[i]!) | 0;
    const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    [h, g, f, e, d, c, b, a] = [g, f, e, (d + one) | 0, c, b, a, (one + two) | 0];
  }
  for (const [i, n] of [a, b, c, d, e, f, g, h].entries()) state[i] = state[i]! + n;
}

/** The stamp of a block. */
export function digestOf(block: string): string {
  const view = padded(new TextEncoder().encode(block));
  const [state, words] = [Int32Array.from(START), new Int32Array(64)];
  for (let at = 0; at < view.byteLength; at += 64) take(state, view, at, words);
  return (state[0]! >>> 0).toString(16).padStart(8, '0');
}
