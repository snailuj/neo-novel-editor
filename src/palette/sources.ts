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

/** `at`: 'words' for a key that works on the book's text where the caret is, 'book' for one that works anywhere in a book. */
interface PageKey { id: string; words: string; key: string; at: 'words' | 'book'; feature?: string; pressed?: string }
const pageKeys = (): PageKey[] => [
  { id: 'key/bold', words: t('Bold'), key: 'CmdOrCtrl+B', at: 'words' },
  { id: 'key/italic', words: t('Italic'), key: 'CmdOrCtrl+I', at: 'words' },
  // by ⌘, which the page takes anywhere: Ctrl+U is half a screen while Vim keys move about
  { id: 'key/underline', words: t('Underline'), key: 'CmdOrCtrl+U', at: 'words', pressed: 'Cmd+U' },
  { id: 'key/strikethrough', words: t('Strikethrough'), key: 'CmdOrCtrl+Shift+S', at: 'words' },
  { id: 'key/placeholder', words: t('Insert a placeholder note'), key: 'CmdOrCtrl+Shift+X', at: 'words' },
  { id: 'key/darling', words: t('Move selected text to Darlings'), key: 'CmdOrCtrl+Shift+D', at: 'words' },
  { id: 'key/footnote', words: t('Add a footnote'), key: 'CmdOrCtrl+Shift+N', at: 'words', feature: 'footnotes' },
  { id: 'key/read-aloud', words: t('Read aloud from the cursor'), key: /Linux/.test(navigator.platform) ? 'CmdOrCtrl+Shift+K' : 'CmdOrCtrl+Shift+U', at: 'words', feature: 'readAloud' },
  { id: 'key/next-chapter', words: t('Go to the next chapter'), key: 'CmdOrCtrl+Alt+Down', at: 'book' },
  { id: 'key/previous-chapter', words: t('Go to the previous chapter'), key: 'CmdOrCtrl+Alt+Up', at: 'book' },
  { id: 'key/next-tab', words: t('Go to the next tab'), key: 'CmdOrCtrl+Alt+Right', at: 'book' },
  { id: 'key/previous-tab', words: t('Go to the previous tab'), key: 'CmdOrCtrl+Alt+Left', at: 'book' },
  { id: 'key/page-column', words: t('Show or hide the page beside the book'), key: 'CmdOrCtrl+\\', at: 'book' },
];

const fromKeys: Source = (spot) => pageKeys().filter(({ feature }) => !feature || app.featureOn?.(feature) !== false).map(({ id, words, key, at, pressed = key }) => {
  const inWords = !!spot.element?.closest('#chapters .chapter-body');
  return {
    id, words, key, place: 'book',
    blocked: !bookOpen() ? t('Open a book first.') : at === 'words' && !inWords ? t('Put the caret in the book first.') : null,
    run: () => (press(pressed, at === 'words' ? document.activeElement : null) ? null : t('There is nothing here for it to work on. Put the caret somewhere else.')),
  };
});

export const ownSources: readonly Source[] = [fromMenu, fromPlugins, fromKeys];
