// Why work on a recording failed, in two forms: `message` for the log, and `plain` for
// the note the person reads.
import { ProgramError } from './exec.ts';

/** How many failures in a row of one step end the work on a recording or a photo. */
export const TRIES = 3;

export class Failure extends Error {
  readonly plain: string;
  constructor(plain: string, detail = plain) {
    super(detail);
    this.name = 'Failure';
    this.plain = plain;
  }
}

/** A failure that no further try can mend, after so many of them. */
export class LastFailure extends Failure {
  readonly tries: number;
  constructor(plain: string, tries: number) {
    super(plain);
    this.name = 'LastFailure';
    this.tries = tries;
  }
}

/** An error as it may stand in the log. The file system's own messages hold the path, so only its code and call are given. */
export function logText(error: unknown): string {
  const { code, syscall } = (error ?? {}) as NodeJS.ErrnoException;
  if (typeof code === 'string') return syscall ? `${code} (${syscall})` : code;
  return error instanceof Error ? error.message : String(error);
}

export function plainReason(error: unknown): string {
  if (error instanceof Failure) return error.plain;
  if (error instanceof ProgramError) {
    const program = error.program.startsWith('ff') ? error.program.replace(/\.exe$/i, '') : 'Whisper';
    return error.fault === 'timeout' ? `${program} took too long on it and was stopped.` : `${program} stopped with an error while working on it.`;
  }
  return 'Something went wrong on this computer while working on it. The log says what.';
}
