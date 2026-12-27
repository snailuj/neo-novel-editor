// The page column's trail of pages, as a browser keeps one. A stop is a stored page id
// (wiki/... or sources/...). Pure.
export class PageHistory {
  #trail: string[] = [];
  #at = -1;

  get current(): string | null {
    return this.#trail[this.#at] ?? null;
  }

  get canBack(): boolean {
    return this.#at > 0;
  }

  get canForward(): boolean {
    return this.#at < this.#trail.length - 1;
  }

  /** Where Back leads, or null at the start. */
  get previous(): string | null {
    return this.canBack ? this.#trail[this.#at - 1]! : null;
  }

  /** Where Forward leads, or null at the end. */
  get next(): string | null {
    return this.canForward ? this.#trail[this.#at + 1]! : null;
  }

  /** A new page: what was ahead goes. The page already shown is not a new stop. */
  visit(id: string): void {
    if (this.current === id) return;
    this.#trail = [...this.#trail.slice(0, this.#at + 1), id];
    this.#at = this.#trail.length - 1;
  }

  /** A page renamed: its stops name the new id, and stops side by side that now match are one. */
  rename(oldId: string, newId: string): void {
    this.#remake((id) => (id === oldId ? newId : id));
  }

  /** A page that is not there to come back to: its stops go. One that was shown gives way to the stop before it. */
  forget(gone: string): void {
    this.#remake((id) => (id === gone ? null : id));
  }

  #remake(now: (id: string) => string | null): void {
    const trail: string[] = [];
    let at = -1;
    this.#trail.forEach((was, i) => {
      const id = now(was);
      if (id !== null && trail.at(-1) !== id) trail.push(id);
      if (i === this.#at) at = trail.length - 1;
    });
    this.#trail = trail;
    this.#at = at < 0 && trail.length ? 0 : at;
  }

  back(): string | null {
    if (!this.canBack) return null;
    return this.#trail[--this.#at]!;
  }

  forward(): string | null {
    if (!this.canForward) return null;
    return this.#trail[++this.#at]!;
  }
}
