// A phone's browser lays the on-screen keyboard over the page instead of shrinking it. The page's
// visible part (visualViewport) says by how much, which goes to --kb (pocket.css reads it) and to
// whoever listens as Capacitor's Keyboard plugin would tell it (Pocket's undo bar).
export interface View extends EventTarget { height: number; offsetTop: number; scale: number }
export interface Root { clientHeight: number; style: { setProperty(name: string, value: string): void } }
export type KeyboardEventName = 'keyboardWillShow' | 'keyboardDidShow' | 'keyboardWillHide' | 'keyboardDidHide';
type Listener = (info: { keyboardHeight: number }) => void;

export function coveredHeight(layoutHeight: number, view: { height: number; offsetTop: number; scale: number }): number {
  if (view.scale > 1.01) return 0; // a pinch shrinks the visible part too
  const covered = Math.round(layoutHeight - view.height - view.offsetTop);
  return covered > 80 ? covered : 0; // less than that is the browser's own bar
}

export function watchKeyboard(view: View, root: Root) {
  const listeners = new Map<KeyboardEventName, Listener[]>();
  let height = 0;
  const look = () => {
    const now = coveredHeight(root.clientHeight, view);
    if (now === height) return;
    const cameOrWent = (height === 0) !== (now === 0);
    height = now;
    root.style.setProperty('--kb', `${now}px`);
    if (!cameOrWent) return;
    for (const when of ['Will', 'Did'] as const) {
      for (const listener of listeners.get(`keyboard${when}${now ? 'Show' : 'Hide'}`) ?? []) listener({ keyboardHeight: now });
    }
  };
  view.addEventListener('resize', look);
  view.addEventListener('scroll', look);
  return {
    addListener(name: KeyboardEventName, listener: Listener): void {
      listeners.set(name, [...(listeners.get(name) ?? []), listener]);
    },
  };
}
