// Runs before Pocket's bridge. The app asks whether window.Capacitor is there to choose its
// touch layout, and Pocket's bridge asks it for the phone's plugins. In a browser there are
// none but a stand-in for the keyboard's, and the platform is neither Android nor iOS.
import { watchKeyboard } from './keyboard.ts';

interface Shell { getPlatform(): string; Plugins: Record<string, unknown>; registerPlugin(name: string): never }

const view = window.visualViewport;

(window as unknown as { Capacitor: Shell }).Capacitor = {
  getPlatform: () => 'web',
  Plugins: view ? { Keyboard: watchKeyboard(view, document.documentElement) } : {},
  registerPlugin(name) { throw new Error(`${name} is not in a browser`); },
};
