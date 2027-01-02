import { startSignIn, type SignIn } from './sign-in.ts';
import type { Say } from './status.ts';

// The app's page. First of its scripts after i18n.js, so that under the cover none of the others hears a key before this
// does, the command palette's included.
declare global {
  interface Window { NeoI18n?: { t: Say }; neoSignIn: SignIn }
}

/** A chapter's or a list's save, whose words wait in the browser by themselves (writes.ts) and go by what is newest then. */
const isSave = (method: string, path: string) => path.startsWith('/v1/files/') && (method === 'PUT' || method === 'DELETE');

/** A change to the devices has a check of its own, which is over when the page's is: it is not for going again by itself. */
const isOnce = (path: string) => path.startsWith('/v1/sign-in/');

window.neoSignIn = startSignIn({
  t: (text, vars) => window.NeoI18n?.t(text, vars) ?? text,
  kind: 'page', shown: 'Neohoard',
  holds: (method, path) => !isSave(method, path) && !isOnce(path),
});
