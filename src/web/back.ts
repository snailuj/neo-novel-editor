// The browser's Back button closes what is open, as Android's does in Pocket, before it leaves.
export interface BackWindow {
  history: { readonly state: unknown; pushState(state: unknown, title: string): void; back(): void };
  addEventListener(type: string, listener: () => void, capture?: boolean): void;
}

/** `close` shuts one thing and says whether it did. */
export function installBack(win: BackWindow, close: () => boolean): void {
  const hold = () => {
    if ((win.history.state as { neo?: boolean } | null)?.neo !== true) win.history.pushState({ neo: true }, '');
  };
  // a browser may skip an entry pushed with no touch behind it, so each touch makes sure of one
  win.addEventListener('pointerdown', hold, true);
  win.addEventListener('keydown', hold, true);
  win.addEventListener('popstate', () => { if (close()) hold(); else win.history.back(); });
}
