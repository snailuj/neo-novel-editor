// A plugin written for API 8, which keeps what it was handed: scripts/plugins.e2e.js makes
// books with it.

'use strict';

NeoPlugins.register({
  id: 'maker',
  apiVersion: 8,
  activate(neo) { window.__maker = neo; }
});
