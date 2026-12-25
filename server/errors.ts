import { GitError } from './history/runner.ts';

// An error the HTTP layer reports to the client as `{ code, message, ...extra }` with
// `status`. Anything that is not an ApiError is a bug and becomes a 500.
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly extra: Record<string, unknown>;

  constructor(code: string, status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

/** What of git's own words may reach a device: these say why and name no file. */
const GIT_SAYS = /could not resolve host|connection (?:refused|timed out)|permission denied \(publickey\)|authentication failed|\[(?:remote )?rejected\]|repository not found/i;

/** An error whose message, for the log, names what a device may not be told; `told` is for the device. */
export class Discreet extends Error {
  readonly told: string;
  constructor(told: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.told = told;
  }
}

/** An error in words a device may be told. Git's own words, and the system's, can name any file of the clone. */
export function toldError(err: unknown): string {
  if (err instanceof Discreet) return err.told;
  if (err instanceof GitError) {
    const why = GIT_SAYS.exec(err.stderr)?.[0] ?? (err.kind === 'timeout' ? 'it did not answer in time' : undefined);
    return `git ${err.args.find((arg) => /^[a-z][a-z-]*$/.test(arg)) ?? ''} failed${why ? ` (${why})` : ''}; the server's log has its words`;
  }
  const { syscall, code } = (err ?? {}) as NodeJS.ErrnoException;
  if (syscall) return `the server could not ${syscall} a file (${code}); its log says which`;
  return err instanceof Error ? err.message : String(err);
}
