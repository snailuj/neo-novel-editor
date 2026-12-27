'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { productName } = require('../package.json'); // names the settings folder

// The settings of the app the writer really uses, read only: a trial copies its library from
// them. Until Neohoard has been opened once they are still in NEO's folder
// (src/store/settings-from-neo.ts). {} when there are none.
function realSettings() {
  const appData = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.platform === 'win32'
      ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  for (const name of [productName, 'NEO']) {
    try { return JSON.parse(fs.readFileSync(path.join(appData, name, 'settings.json'), 'utf8')); } catch { /* none here */ }
  }
  return {};
}

module.exports = { realSettings };
