/** How long the click of a press may be in coming, once the pointer is up. A finger's comes some while after it lifts. */
const CLICK_MS = 500;

/**
 * Whether something is being pressed, so that what is under the press is not moved: a pointer went down
 * on one of `pointer`, or a key on one of `keys`. A click is of what is there as it comes, so a press
 * lasts until its click was acted on, or none has come. Then `letGo` is told, once a press.
 */
export function pressHold({ pointer, keys, letGo }: { pointer: EventTarget[]; keys: EventTarget[]; letGo(): void }) {
  let held = false;
  /** The pointer is up, and its click has not come. */
  let lifted = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hold = () => {
    clearTimeout(timer);
    held = true;
    lifted = false;
  };
  const drop = () => {
    clearTimeout(timer);
    held = false;
    lifted = false;
  };
  const release = (after: number) => {
    if (!held) return;
    clearTimeout(timer);
    timer = setTimeout(() => { drop(); letGo(); }, after);
  };
  for (const at of pointer) at.addEventListener('pointerdown', hold, true);
  for (const at of keys) at.addEventListener('keydown', hold, true);
  window.addEventListener('pointerup', () => { lifted = held; release(CLICK_MS); }, true);
  // on its way to what it is of, which answers it first
  window.addEventListener('click', () => { if (lifted) release(0); }, true);
  for (const over of ['pointercancel', 'keyup']) window.addEventListener(over, () => { release(0); }, true);
  window.addEventListener('blur', () => { release(0); });
  return {
    get held() { return held; },
    /** The writer has gone on elsewhere: what was pressed holds nothing. */
    drop,
  };
}
