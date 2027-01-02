// One question to the server's sign-in routes, and its answer as the page's states take it.

export interface Answer { status: number; body: Record<string, unknown> }

const ANSWER_MS = 8_000;

/** Under `/v1/sign-in`: POST with a body, else GET. null: no answer, or one that is not the library server's. */
export const createAsk = (fetchFn: typeof fetch) => async function ask(route: string, body?: object): Promise<Answer | null> {
  try {
    const res = await fetchFn(`/v1/sign-in${route}`, {
      method: body ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(ANSWER_MS),
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const answer = res.status === 204 ? {} : await res.json() as Record<string, unknown> | null;
    return answer && (res.ok || typeof answer.code === 'string') ? { status: res.status, body: answer } : null;
  } catch (err) {
    console.warn(`sign-in: no answer to ${route || 'the first question'}`, (err as Error).message);
    return null;
  }
};
