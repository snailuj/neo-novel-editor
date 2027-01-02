import { ApiError } from '../errors.ts';

/**
 * A refusal of a request that had no session. Its path can name a note, so the log takes the route
 * alone (http.ts). `headers` go out with it.
 */
export class TurnedAway extends ApiError {
  readonly headers: Record<string, string>;

  constructor(code: string, status: number, message: string, headers: Record<string, string> = {}) {
    super(code, status, message);
    this.headers = headers;
  }
}
