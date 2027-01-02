// The phone's own word, asked with no server: it counts only where it answers this question and says it checked the person.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bufferToBase64URLString } from '@simplewebauthn/browser';
import { createPasskeys } from '../../../src/web/sign-in-passkeys.ts';

const PRESENT = 0b001;
const VERIFIED = 0b100;

/** A phone that answers with `flags`, and with the challenge it was asked unless told of another. */
function phone({ flags = PRESENT | VERIFIED, challenge, type = 'webauthn.get' }: { flags?: number; challenge?: string; type?: string } = {}) {
  const asked: PublicKeyCredentialRequestOptions[] = [];
  const credentials = {
    async get({ publicKey }: CredentialRequestOptions) {
      asked.push(publicKey!);
      const data = { type, challenge: challenge ?? bufferToBase64URLString(publicKey!.challenge as ArrayBuffer), origin: 'https://host.example.ts.net' };
      const authenticatorData = new Uint8Array(37);
      authenticatorData[32] = flags;
      return { response: { clientDataJSON: new TextEncoder().encode(JSON.stringify(data)).buffer, authenticatorData: authenticatorData.buffer } };
    },
  } as unknown as CredentialsContainer;
  return { asked, passkeys: createPasskeys({ hostname: 'host.example.ts.net', secure: true, credentials: () => credentials }) };
}
const KEY = { id: 'a2V5LTE', transports: ['internal'] };

test('the phone is asked for this device\'s passkey and for the person, with a new challenge each time', async () => {
  const { asked, passkeys } = phone();
  assert.deepEqual([await passkeys.alone(KEY), await passkeys.alone(KEY)], [true, true]);
  for (const options of asked) {
    assert.equal(options.userVerification, 'required');
    assert.deepEqual(options.allowCredentials!.map((one) => [bufferToBase64URLString(one.id as ArrayBuffer), one.transports]), [['a2V5LTE', ['internal']]]);
    assert.ok(options.challenge.byteLength >= 16);
  }
  assert.notDeepEqual(asked[0]!.challenge, asked[1]!.challenge);
});

test('an answer that did not check the person, or answers something else, opens nothing', async () => {
  for (const other of [{ flags: PRESENT }, { flags: 0 }, { challenge: 'b2xk' }, { type: 'webauthn.create' }]) {
    assert.equal(await phone(other).passkeys.alone(KEY), false, JSON.stringify(other));
  }
});

test('there can be a passkey at a name over https or on localhost, and not at a number, over http or in an old browser', () => {
  const at = (hostname: string, secure = true, has = true) => createPasskeys({ hostname, secure, credentials: () => (has ? {} as CredentialsContainer : undefined) }).missing();
  assert.deepEqual([at('host.example.ts.net'), at('localhost')], [null, null]);
  for (const number of ['127.0.0.1', '100.64.0.7', '[::1]', '[fd7a:115c:a1e0::1]']) assert.equal(at(number), 'address', number);
  assert.equal(at('host.example.ts.net', false, false), 'address');
  assert.equal(at('host.example.ts.net', true, false), 'browser');
});
