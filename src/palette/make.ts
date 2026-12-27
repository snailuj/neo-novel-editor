/** An element with its class, its words and its attributes. */
export const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '', attributes: Record<string, string> = {}): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  return el;
};
