// A plugin with a command there from the start, one bound while NEO runs, and one that fails
// (tests/e2e/palette.spec.mjs). window.tide holds those that ran.

'use strict';

window.tide = [];

NeoPlugins.register({
  id: 'tide',
  apiVersion: 1,
  activate(neo) {
    neo.addCommand('now', () => { window.tide.push('now'); });
    neo.addCommand('breaks', async () => { throw new Error('the gauge is stuck'); });
    window.bindLater = () => neo.addCommand('later', () => { window.tide.push('later'); });
  },
});
