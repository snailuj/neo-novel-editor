// Words the writer sees, in NEO's language (i18n.js, window.NeoI18n): the English text is the
// key, so a string with no translation shows as written. scripts/i18n.js finds the t('…')
// calls in the files it lists, for locales/_template.json; the text must be a literal there.
declare const NeoI18n: { t(text: string, vars?: Record<string, string | number>): string; fmtNum(n: number): string } | undefined;

/** What went wrong, without the words Electron and the host put before it. */
export const why = (err: unknown): string => (err instanceof Error ? err.message : String(err))
  .replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '').replace(/^plugin \S+: \S+ failed: /, '').replace(/\.$/, '');

/** `n`, as a number, picks the plural form (TRANSLATING.md). */
export const t = (text: string, vars: Record<string, string | number> = {}): string => (typeof NeoI18n !== 'undefined'
  ? NeoI18n.t(text, vars)
  : text.replace(/\{(\w+)\}/g, (whole, name: string) => String(vars[name] ?? whole)));

/** A number as the writer's language writes it. */
export const count = (n: number): string => (typeof NeoI18n !== 'undefined' ? NeoI18n.fmtNum(n) : String(n));
