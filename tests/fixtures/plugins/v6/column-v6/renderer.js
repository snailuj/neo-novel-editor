// A plugin written for API 6, one version before the page column: it writes down whether the
// host handed it a column(), for tests/e2e/split-column.spec.mjs.

'use strict';

window.__columnV6 = { activated: false, column: 'unset' };

NeoPlugins.register({
  id: 'column-v6',
  apiVersion: 6,
  activate(neo) {
    window.__columnV6 = { activated: true, column: typeof neo.column };
  }
});
