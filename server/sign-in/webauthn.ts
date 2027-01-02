// The two WebAuthn ceremonies, as @simplewebauthn/server does them, for the name a request asked
// this server by. The guard has already accepted that name as the server's own. User verification
// (a fingerprint, a face or the screen lock) is required in both.
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { isIPv4 } from 'node:net';
import { ApiError } from '../errors.ts';
import type { Device } from './files.ts';

export interface Party { rpId: string; origin: string }

/** Who the passkey is for. Behind `tailscale serve` the https is done in front of us, so the origin is https whatever we were asked over. */
export function partyOf(host = ''): Party {
  const url = URL.parse(`https://${host.toLowerCase()}`);
  const name = url?.hostname ?? '';
  if (!url || name.startsWith('[') || isIPv4(name)) {
    throw new ApiError('needs_address', 400, 'a passkey needs a name, not an address: open the server\'s https address');
  }
  return { rpId: name, origin: name === 'localhost' ? URL.parse(`http://${host}`)!.origin : url.origin };
}

export const registrationOptions = ({ rpId }: Party, name: string) => generateRegistrationOptions({
  rpName: 'Neohoard', rpID: rpId, userName: name, attestationType: 'none',
  authenticatorSelection: { userVerification: 'required' },
});

const expected = (party: Party, challenge: string) => ({ expectedChallenge: challenge, expectedOrigin: party.origin, expectedRPID: party.rpId, requireUserVerification: true });

/** What is kept of a new passkey; it throws when the answer is not a verified one. */
export async function verifyAdd(party: Party, challenge: string, response: unknown) {
  const { verified, registrationInfo } = await verifyRegistrationResponse({ response: response as RegistrationResponseJSON, ...expected(party, challenge) });
  if (!verified) throw new Error('the registration was not verified');
  const { id, publicKey, counter, transports } = registrationInfo.credential;
  return { credentialId: id, publicKey: Buffer.from(publicKey).toString('base64url'), counter, ...(transports ? { transports } : {}) };
}

export const checkOptions = ({ rpId }: Party, { credentialId, transports }: Device) => generateAuthenticationOptions({
  rpID: rpId, userVerification: 'required', allowCredentials: [{ id: credentialId!, transports: transports as never }],
});

/** The passkey's new count; it throws unless this is a verified answer of the device's own passkey. */
export async function verifyCheck(party: Party, challenge: string, response: unknown, device: Device, counter: number): Promise<number> {
  const answer = response as AuthenticationResponseJSON;
  // the library takes the public key it is given and does not look whose id the answer names
  if (answer?.id !== device.credentialId) throw new Error('the answer names another passkey');
  const { verified, authenticationInfo } = await verifyAuthenticationResponse({
    response: answer, ...expected(party, challenge),
    credential: { id: device.credentialId!, publicKey: Buffer.from(device.publicKey!, 'base64url'), counter },
  });
  if (!verified) throw new Error('the signature was not verified');
  return authenticationInfo.newCounter;
}
