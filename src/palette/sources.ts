// Where NEO's own commands come from: the menu (menu-commands.js), the plugins (plugins.js), and the
// keys the page answers itself, which are in no menu. A page with no menu, such as the phone's, has
// what is left.
import { t } from '../hoard/say.ts';
import { asKeyPress, type Command, type Place } from './commands.ts';

/** Where the writer was as the palette opened. */
export interface Spot {
  element: HTMLElement | null;
  /** The caret is in text that can be typed in. */
  typing: boolean;
  /** Some words are chosen. */
  chosen: boolean;
  /** The caret, or what is chosen, is in a chapter, though the keyboard may be on a button. */
  inChapter: boolean;
  /** The caret is in words that can be bold, by the browser's own account of them: a chapter's, a title's, a card's. Those of a note's editor can't, for it takes plain text and has commands of its own. */
  styled: boolean;
}
export type Source = (spot: Spot) => Command[];

export function placeWords({ place }: Pick<Command, 'place'>): string {
  if (place === 'book') return t('In a book');
  if (place === 'books') return t('In Books');
  return place === 'note' ? t('In a note') : '';
}

interface MenuCommand { id: string; words: string; key: string | null; place: Exclude<Place, 'note'>; enabled: boolean; role?: string }
interface PluginCommand { plugin: string; id: string; title: string }
interface App {
  neo?: { menuCommands?(): MenuCommand[]; runMenuCommand(id: string): Promise<void> };
  NeoPlugins?: { commands(): PluginCommand[]; runCommand(plugin: string, id: string, failed: (err: unknown) => void): void };
  featureOn?(feature: string): boolean;
}
const app = window as unknown as App;
export const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const bookOpen = () => document.getElementById('editor-view')?.hidden === false;

/** Presses a key where the writer is, who has been put back there. False when nothing there took it. */
function press(key: string, at: Element | null): boolean {
  return !(at ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { ...asKeyPress(key, MAC), bubbles: true, cancelable: true }));
}

function whyNot({ role, place, enabled }: MenuCommand, spot: Spot): string | null {
  if (place === 'book' && !bookOpen()) return t('Open a book first.');
  if (place === 'text' && !spot.typing && !(role === 'copy' && spot.chosen)) return t('Put the caret in some text first.');
  if ((role === 'cut' || role === 'copy') && !spot.chosen) return t('Choose some words first.');
  if (enabled) return null;
  return place === 'books' ? t('This is for books. Go to Books first.') : t('This is turned off in the menu just now.');
}

/** Tells the page that a key went by. That ends its hold on an italic or a dash it has just made of what was typed (app/typing-rules.js), or the next undo would be of that. */
const pressNothing = () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true })); };

/** As a click on the menu's item does it. NEO's own undo is asked for by its key, and the browser's by the menu. */
async function runItem({ id, role, key }: MenuCommand) {
  if (role !== 'undo' && role !== 'redo') pressNothing();
  else if (key && press(key, document.activeElement)) return;
  await app.neo!.runMenuCommand(id);
}

const fromMenu: Source = (spot) => (app.neo?.menuCommands?.() ?? [])
  // the plugins' own are read below, for the menu lists those with nothing to run them yet
  .filter(({ id }) => !id.startsWith('plugin:'))
  .map((item) => ({ id: item.id, words: item.words, key: item.key, place: item.place, blocked: whyNot(item, spot), run: () => runItem(item) }));

const fromPlugins: Source = () => (app.NeoPlugins?.commands() ?? []).map(({ plugin, id, title }) => ({
  id: `plugin:${plugin}.${id}`, words: title, key: null, place: '', blocked: null,
  run: () => new Promise((_resolve, reject) => { pressNothing(); app.NeoPlugins!.runCommand(plugin, id, reject); }),
}));

/** `at`: 'styled' and 'chapter' for a key that works on such words (Spot), 'caret' for one that begins where the caret is, if it is anywhere, and 'book' for one of the whole book. */
interface PageKey {
  id: string; words: string; key: string; at: 'styled' | 'chapter' | 'caret' | 'book'; feature?: string; pressed?: string;
  /** What the browser does with the key, where NEO leaves it to it. A key the code presses it does not hear. */
  browser?: 'bold' | 'italic' | 'underline';
}
const pageKeys = (): PageKey[] => [
  { id: 'key/bold', words: t('Bold'), key: 'CmdOrCtrl+B', at: 'styled', browser: 'bold' },
  { id: 'key/italic', words: t('Italic'), key: 'CmdOrCtrl+I', at: 'styled', browser: 'italic' },
  // by ⌘, which the page takes anywhere: Ctrl+U is half a screen while Vim keys move about
  { id: 'key/underline', words: t('Underline'), key: 'CmdOrCtrl+U', at: 'styled', pressed: 'Cmd+U', browser: 'underline' },
  { id: 'key/strikethrough', words: t('Strikethrough'), key: 'CmdOrCtrl+Shift+S', at: 'styled' },
  { id: 'key/placeholder', words: t('Insert a placeholder note'), key: 'CmdOrCtrl+Shift+X', at: 'chapter' },
  { id: 'key/darling', words: t('Move selected text to Darlings'), key: 'CmdOrCtrl+Shift+D', at: 'chapter' },
  { id: 'key/footnote', words: t('Add a footnote'), key: 'CmdOrCtrl+Shift+N', at: 'chapter', feature: 'footnotes' },
  { id: 'key/read-aloud', words: t('Read aloud from the cursor'), key: /Linux/.test(navigator.platform) ? 'CmdOrCtrl+Shift+K' : 'CmdOrCtrl+Shift+U', at: 'caret', feature: 'readAloud' },
  { id: 'key/next-chapter', words: t('Go to the next chapter'), key: 'CmdOrCtrl+Alt+Down', at: 'book' },
  { id: 'key/previous-chapter', words: t('Go to the previous chapter'), key: 'CmdOrCtrl+Alt+Up', at: 'book' },
  { id: 'key/next-tab', words: t('Go to the next tab'), key: 'CmdOrCtrl+Alt+Right', at: 'book' },
  { id: 'key/previous-tab', words: t('Go to the previous tab'), key: 'CmdOrCtrl+Alt+Left', at: 'book' },
  { id: 'key/page-column', words: t('Show or hide the page beside the book'), key: 'CmdOrCtrl+\\', at: 'book' },
];

/** As the browser does it for its key: the page is asked first, and one that refuses has said why. */
function style(browser: NonNullable<PageKey['browser']>): boolean {
  const asked = new InputEvent('beforeinput', { inputType: `format${browser[0]!.toUpperCase()}${browser.slice(1)}`, bubbles: true, cancelable: true, composed: true });
  return !(document.activeElement ?? document.body).dispatchEvent(asked) || document.execCommand(browser);
}

function whyNotKey(at: PageKey['at'], spot: Spot): string | null {
  if (at === 'styled' && spot.styled) return null; // of a book's page on the shelf too
  if (!bookOpen()) return t('Open a book first.');
  return at === 'styled' || (at === 'chapter' && !spot.inChapter) ? t('Put the caret in the book first.') : null;
}

const fromKeys: Source = (spot) => pageKeys().filter(({ feature }) => !feature || app.featureOn?.(feature) !== false).map(({ id, words, key, at, pressed = key, browser }) => ({
  id, words, key, place: 'book', onWords: at === 'styled', blocked: whyNotKey(at, spot),
  run: () => (press(pressed, at === 'book' ? null : document.activeElement) || (browser && style(browser)) ? null : t('There is nothing here for it to work on. Put the caret somewhere else.')),
}));

export const ownSources: readonly Source[] = [fromMenu, fromPlugins, fromKeys];
