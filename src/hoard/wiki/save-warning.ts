/** Where an editor's warnings go. */
export interface Warnings {
  warn(text: string): void;
  /** The warning taken back, if it is still the one that shows. */
  unwarn(text: string): void;
}

/** An editor's warning that a save failed, which stands until one goes through. */
export function saveWarning(o: Warnings) {
  let said = '';
  return {
    failed(text: string) { said = text; o.warn(text); },
    saved() { if (said) o.unwarn(said); said = ''; },
  };
}
