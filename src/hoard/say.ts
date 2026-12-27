// Words the writer sees, in NEO's language (i18n.js, window.NeoI18n): the English text is the
// key, so a string with no translation shows as written. scripts/i18n.js finds the t('…')
// calls in the files it lists, for locales/_template.json; the text must be a literal there.
// A count is given as a number, for its plural (locales/en.json).
type Vars = Record<string, string | number>;
declare const NeoI18n: { t(text: string, vars?: Vars): string } | undefined;

/** What went wrong, without the words Electron and the host put before it. */
export const why = (err: unknown): string => (err instanceof Error ? err.message : String(err))
  .replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '').replace(/^plugin \S+: \S+ failed: /, '').replace(/\.$/, '');

export const t = (text: string, vars: Vars = {}): string => (typeof NeoI18n !== 'undefined'
  ? NeoI18n.t(text, vars)
  : text.replace(/\{(\w+)\}/g, (whole, name: string) => String(vars[name] ?? whole)));
