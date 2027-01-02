// A passkey authenticator in software, so that the server's real library verifies real signatures:
// ES256 keys, attestation "none". Each `twist` makes one thing about an answer wrong.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

export interface Twist {
  /** User verification: a fingerprint, a face or the screen lock. */
  uv?: boolean;
  origin?: string;
  rpId?: string;
  challenge?: string;
  type?: string;
  counter?: number;
}

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest();

/** CBOR, as much of it as a registration needs. */
function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
}

function cbor(value: unknown): Buffer {
  if (typeof value === 'number') return value < 0 ? head(1, -1 - value) : head(0, value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  const entries = value instanceof Map ? [...value] : Object.entries(value as object);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

const uint = (n: number, bytes: number) => { const b = Buffer.alloc(bytes); b.writeUIntBE(n, 0, bytes); return b; };

export function authenticator() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const coseKey = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
  const credentialId = randomBytes(20);
  const id = credentialId.toString('base64url');
  let counter = 0;

  const clientData = (type: string, challenge: string, origin: string, twist: Twist) => Buffer.from(JSON.stringify({
    type: twist.type ?? type, challenge: twist.challenge ?? challenge, origin: twist.origin ?? origin, crossOrigin: false,
  }));

  /** User present, and verified unless the twist says not. */
  function authData(rpId: string, twist: Twist, attested?: Buffer): Buffer {
    const flags = 0x01 | (twist.uv === false ? 0 : 0x04) | (attested ? 0x40 : 0);
    return Buffer.concat([sha256(twist.rpId ?? rpId), Buffer.from([flags]), uint(twist.counter ?? counter, 4), ...(attested ? [attested] : [])]);
  }

  const answer = (response: object) => ({ id, rawId: id, type: 'public-key', response, clientExtensionResults: {} });

  return {
    id,
    /** The public key as the server keeps it. */
    publicKey: coseKey.toString('base64url'),
    /** What Chromium's virtual authenticator takes (CDP `WebAuthn.addCredential`). */
    virtual: (rpId: string) => ({
      credentialId: credentialId.toString('base64'), isResidentCredential: false, rpId,
      privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), signCount: counter,
    }),
    /** As `navigator.credentials.create` answers the registration `options`. */
    register(options: { challenge: string; rp: { id?: string } }, origin: string, twist: Twist = {}) {
      const attested = Buffer.concat([Buffer.alloc(16), uint(credentialId.length, 2), credentialId, coseKey]);
      const attestationObject = cbor({ fmt: 'none', attStmt: {}, authData: authData(options.rp.id!, twist, attested) });
      return answer({
        clientDataJSON: clientData('webauthn.create', options.challenge, origin, twist).toString('base64url'),
        attestationObject: attestationObject.toString('base64url'), transports: ['internal'],
      });
    },
    /** As `navigator.credentials.get` answers the authentication `options`. */
    assert(options: { challenge: string; rpId?: string }, origin: string, twist: Twist = {}) {
      counter += 1;
      const data = clientData('webauthn.get', options.challenge, origin, twist);
      const authenticatorData = authData(options.rpId!, twist);
      return answer({
        clientDataJSON: data.toString('base64url'), authenticatorData: authenticatorData.toString('base64url'),
        signature: sign('sha256', Buffer.concat([authenticatorData, sha256(data)]), privateKey).toString('base64url'),
      });
    },
  };
}

export type Authenticator = ReturnType<typeof authenticator>;
