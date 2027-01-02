// What a writer needs to be able to read and hit, measured on the page as it is drawn.

/**
 * Texts under `root` that stand out from what is painted behind them by less than 4.5 to 1, and how many were looked at.
 * With them, how far the outline of a box at `root`, and the bar at the start of a chosen row in it, stand out from what is on either side.
 */
export const contrast = (page, root) => page.evaluate((selector) => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (color) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const light = (color) => {
    const [r, g, b] = color.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const paint = (el) => rgba(getComputedStyle(el).backgroundColor);
  /** An editor's selection lies over what is behind the editor, and under the text's own tints. */
  const selection = (content, box) => [...content.parentElement.querySelectorAll(':scope > .cm-selectionLayer .cm-selectionBackground')].find((el) => {
    const at = el.getBoundingClientRect();
    // they meet at a fraction of a pixel where one ends and the other starts
    return Math.min(at.right, box.right) - Math.max(at.left, box.left) > 1 && Math.min(at.bottom, box.bottom) - Math.max(at.top, box.top) > 1;
  });
  const behind = (el, box) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      layers.push(paint(e));
      if (layers.at(-1)[3] === 1) break;
      const chosen = e.classList.contains('cm-content') && selection(e, box);
      if (chosen) layers.push(paint(chosen));
    }
    return layers.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255, 1]);
  };
  const ratio = (one, other) => {
    const [a, b] = [light(one), light(other)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  };
  const edges = [...document.querySelectorAll(`${selector}, ${selector} [role=option][aria-selected=true]`)].flatMap((el) => {
    const { borderInlineStartWidth: width, borderInlineStartColor: color } = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return parseFloat(width) ? [behind(el, box), behind(el.parentElement, box)].map((side) => ratio(over(rgba(color), side), side)) : [];
  });
  const faint = [];
  let seen = 0;
  for (const at of document.querySelectorAll(selector)) {
    const texts = document.createTreeWalker(at, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { data, parentElement: el } = texts.currentNode;
      if (!data.replace(/\u200b/g, '').trim() || !el.checkVisibility({ visibilityProperty: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      let under = behind(el, range.getBoundingClientRect());
      // the browser's own selection, where the editor has not hidden it, lies over the tints
      if (getSelection().containsNode(texts.currentNode, true)) under = over(rgba(getComputedStyle(el, '::selection').backgroundColor), under);
      const out = ratio(over(rgba(getComputedStyle(el).color), under), under);
      seen += 1;
      if (out < 4.5) faint.push(`${out.toFixed(2)} "${data.trim()}"`);
    }
  }
  return { faint, seen, edges };
}, root);

/** Buttons and rows under `root` that are less to press than what presses them needs, 32 pixels for a mouse and 44 for a finger, either way and by the page's own measure. */
export const small = (page, root) => page.evaluate((selector) => [...document.querySelectorAll(selector)]
  .flatMap((at) => [...at.querySelectorAll('button, [role=option]')])
  .filter((el) => { const least = matchMedia('(pointer: coarse)').matches ? 44 : 32; return el.checkVisibility({ visibilityProperty: true }) && (el.offsetHeight < least || el.offsetWidth < least); })
  .map((el) => `${el.textContent} ${el.offsetWidth}x${el.offsetHeight}`), root);
