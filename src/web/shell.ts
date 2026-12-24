// Runs before Pocket's bridge. The app asks whether window.Capacitor is there to choose its
// touch layout, and Pocket's bridge asks it for the phone's plugins. In a browser there are
// none, so every plugin is absent and the platform is neither Android nor iOS.
interface Shell { getPlatform(): string; Plugins: Record<string, never>; registerPlugin(name: string): never }

(window as unknown as { Capacitor: Shell }).Capacitor = {
  getPlatform: () => 'web',
  Plugins: {},
  registerPlugin(name) { throw new Error(`${name} is not in a browser`); },
};
