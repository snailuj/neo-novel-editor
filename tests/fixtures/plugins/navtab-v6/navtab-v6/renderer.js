// A plugin written for API 6, one version before nav tabs: it asks for one and writes down what
// the host answered, for tests/e2e/nav-tabs.spec.mjs.

'use strict';

window.__navV6 = { error: null };

NeoPlugins.register({
  id: 'navtab-v6',
  apiVersion: 6,
  activate(neo) {
    try {
      neo.addPane({ id: 'pages', title: 'Pages', nav: true });
    } catch (err) {
      window.__navV6.error = `${err.name}: ${err.message}`;
    }
  }
});
