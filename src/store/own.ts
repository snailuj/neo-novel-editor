// The folders the app itself writes to at the top of a library. The server serves them whatever list
// of folders it was given (server/folders.ts), and the browser writes to them by these names. A new
// one goes here, or a server with a list refuses the write.

/** A deleted book goes here, whole, where the writer can get it back. */
export const DELETED_BOOKS = 'Deleted Books';
/** Words whose book or chapter was gone when they came to be saved. */
export const UNSAVED = 'Unsaved';
/** The version the server set beside one it kept, after a pull. */
export const CONFLICTS = 'Conflicts';
/** The app's own records: marks, page details, ops. */
export const RECORDS = '.neo';

export const OWN_FOLDERS: readonly string[] = [RECORDS, CONFLICTS, UNSAVED, DELETED_BOOKS];
