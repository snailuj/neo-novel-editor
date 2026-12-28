// A plugin written for API 9, which keeps what it was handed: scripts/plugins.e2e.js makes
// books with it, and names a book's hub.

'use strict';

NeoPlugins.register({
  id: 'maker',
  apiVersion: 9,
  activate(neo) { window.__maker = neo; }
});
