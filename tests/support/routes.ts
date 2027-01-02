// A request of each route of the server under `/v1` but sign-in's own, and the methods it takes.
// reach.test.ts fails on a route in the server's source that has no row here, and sign-in.test.ts
// asks each of them with nobody signed in.

export const filePath = (p: string) => `/v1/files/${p.split('/').map(encodeURIComponent).join('/')}`;

export const TAKES: Record<string, [url: string, ...methods: string[]]> = {
  '/v1/state': ['/v1/state', 'GET'],
  '/v1/changes': ['/v1/changes', 'GET'],
  '/v1/moves': ['/v1/moves', 'POST'],
  '/v1/files/': [filePath('lore/Tide.html'), 'GET', 'PUT', 'DELETE'],
  '/v1/waiting': ['/v1/waiting', 'GET'],
  '/v1/waiting/': [`/v1/waiting/${'0'.repeat(64)}/original`, 'GET'],
  '/v1/ops/': ['/v1/ops/ping', 'POST'],
  '/v1/ops/jobs/': ['/v1/ops/jobs/none', 'GET'],
  '/v1/print': ['/v1/print', 'GET', 'POST'],
  '/v1/print/': ['/v1/print/none', 'GET', 'DELETE'],
  '/v1/log': ['/v1/log', 'POST'],
  '/v1/hoard/': ['/v1/hoard/no-such'],
  '/projects': ['/v1/hoard/projects', 'GET'],
  '/projects/': ['/v1/hoard/projects/Plan', 'GET'],
  '/librarian/': ['/v1/hoard/librarian/lint', 'POST'],
  'jobs/': ['/v1/hoard/librarian/jobs/none', 'GET'],
};
