// Why work on a recording failed, in two forms: `message` for the log, and `plain` for
// the note the person reads.
import { ProgramError } from './exec.ts';

export class Failure extends Error {
  readonly plain: string;
  constructor(plain: string, detail = plain) {
    super(detail);
    this.name = 'Failure';
    this.plain = plain;
  }
}

export function plainReason(error: unknown): string {
  if (error instanceof Failure) return error.plain;
  if (error instanceof ProgramError) {
    const program = error.program.startsWith('ff') ? error.program.replace(/\.exe$/i, '') : 'Whisper';
    return error.fault === 'timeout' ? `${program} took too long on it and was stopped.` : `${program} stopped with an error while working on it.`;
  }
  return 'Something went wrong on this computer while working on it. The log says what.';
}
