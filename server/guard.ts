// Who may ask anything of this server, decided from the request line and headers alone. It
// has no sign-in: what stands between the library and a web page open on another device of
// the network is this.
//   Host: a name of this server's own, so a public name re-pointed here (DNS rebinding) is
//     turned away before anything is read.
//   Origin, Sec-Fetch-*: the browser's word on which page asked, so another site's page can
//     change nothing. Browsers send Sec-Fetch-* over https and to localhost only.
import type { IncomingHttpHeaders } from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';
import { ApiError } from './errors.ts';

export interface GuardOptions { bindHost?: string; allowHosts?: readonly string[] }

/** `[v6]` or a name, then perhaps a port. */
const HOST = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:\d{1,5})?$/;
const ORIGIN = /^(https?):\/\/[^/?#@\s\\]+$/i;

/**
 * An address cannot be re-pointed, and neither can a name no public DNS can hand out: one
 * with no dot, or one in a tailnet. Any other name has to be given to the server.
 */
function ownName(name: string, { bindHost, allowHosts = [] }: GuardOptions): boolean {
  if (name.startsWith('[')) return isIPv6(name.slice(1, -1));
  if (isIPv4(name) || name === 'localhost' || !name.includes('.') || name.endsWith('.ts.net')) return true;
  return name === bindHost?.toLowerCase() || allowHosts.includes(name);
}

/** Same host and port. The scheme may differ from ours, behind a proxy that does the https. */
function sameOrigin(origin: string, host: string): boolean {
  const scheme = ORIGIN.exec(origin)?.[1];
  const from = URL.parse(origin);
  // the Host is parsed under the same scheme, so a default port is dropped from both
  return scheme !== undefined && from !== null && from.host === URL.parse(`${scheme}://${host}`)?.host;
}

/** A reader following a link: the one request another site may start. */
function followsLink(method: string, headers: IncomingHttpHeaders): boolean {
  return method === 'GET' && headers['sec-fetch-mode'] === 'navigate' && (headers['sec-fetch-dest'] ?? 'document') === 'document';
}

const foreignOrigin = () => new ApiError('foreign_origin', 403, 'a page of another origin may not ask this server');

/** Why this request is refused, or null. `toPage`: it asks for a page, not for the API. */
export function refusal(method: string, headers: IncomingHttpHeaders, options: GuardOptions & { toPage?: boolean }): ApiError | null {
  const host = headers.host?.toLowerCase() ?? '';
  const name = HOST.exec(host)?.[1];
  if (name === undefined || !ownName(name, options)) {
    return new ApiError('foreign_host', 421, `this server does not answer to the Host ${JSON.stringify(host)}; to use that name, start it with --allow-host`);
  }
  if (headers.origin !== undefined) return sameOrigin(headers.origin, host) ? null : foreignOrigin();
  const site = headers['sec-fetch-site'];
  if (site !== 'cross-site' && site !== 'same-site') return null;
  return options.toPage && followsLink(method, headers) ? null : foreignOrigin();
}
