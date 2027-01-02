// The two web-page notes the tasks are kept in, and where they are unless a command is told
// otherwise. Their items are the writer's own words, which no rule of the librarian's
// judges or rewrites.

export const TASK_NOTES = { tasks: 'projects/Task Backlog.html', done: 'projects/Tasks Done.html' } as const;

export const isTaskNote = (relpath: string): boolean => (Object.values(TASK_NOTES) as string[]).includes(relpath);
