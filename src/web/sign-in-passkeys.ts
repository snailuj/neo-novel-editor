import { base64URLStringToBuffer, bufferToBase64URLString, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { Passkeys } from './sign-in-gate.ts';

// The phone's side of a check: its fingerprint, face or screen lock.

export interface PasskeyPlace {
  hostname: string;
  secure: boolean;
  /** undefined: a browser with no passkeys. */
  credentials(): CredentialsContainer | undefined;
}
const here = (): PasskeyPlace => ({
  hostname: location.hostname, secure: isSecureContext, credentials: () => ('PublicKeyCredential' in window ? navigator.credentials : undefined),
});

/** A passkey belongs to a name, so the standard has none for a bare IP address. */
const isNumber = (hostname: string) => hostname.startsWith('[') || /^[\d.]+$/.test(hostname);
/** WebAuthn: the byte of flags after the 32 of the address's hash, and the one for "the person was checked". */
const FLAGS = 32;
const VERIFIED = 0b100;

export function createPasskeys(place: PasskeyPlace = here()): Passkeys {
  return {
    missing() {
      if (!place.secure || isNumber(place.hostname)) return 'address';
      return place.credentials() ? null : 'browser';
    },
    async add(options) {
      const answer = await startRegistration({ optionsJSON: options as PublicKeyCredentialCreationOptionsJSON });
      return { answer, key: { id: answer.id, transports: answer.response.transports } };
    },
    check: (options) => startAuthentication({ optionsJSON: options as PublicKeyCredentialRequestOptionsJSON }),
    async alone({ id, transports }) {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const given = await place.credentials()!.get({
        publicKey: {
          challenge, userVerification: 'required', timeout: 60_000,
          allowCredentials: [{ id: base64URLStringToBuffer(id), type: 'public-key', transports: transports as AuthenticatorTransport[] | undefined }],
        },
      }) as PublicKeyCredential | null;
      const response = given?.response as AuthenticatorAssertionResponse | undefined;
      if (!response) return false;
      const said = JSON.parse(new TextDecoder().decode(response.clientDataJSON)) as { type: string; challenge: string };
      const flags = new Uint8Array(response.authenticatorData)[FLAGS] ?? 0;
      return said.type === 'webauthn.get' && said.challenge === bufferToBase64URLString(challenge.buffer) && (flags & VERIFIED) !== 0;
    },
  };
}
