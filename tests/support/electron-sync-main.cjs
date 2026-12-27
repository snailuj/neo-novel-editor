// The app's main process for a test of two devices on one server: a clock the test pushes
// forward (globalThis.__clock.by), the half-minute sync tick every half second, and requests
// allowed to the test's own loopback server only, which globalThis.__clock.online turns off.
// Requests for a path with globalThis.__clock.lose in it (a string) fail. The first save of a path with
// globalThis.__clock.cut in it reaches the server, and the line is gone before its answer.
const path = require('node:path');

const clock = { by: 0, online: true, lose: null, cut: null };
globalThis.__clock = clock;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + clock.by;
const realInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => realInterval(fn, ms === 30_000 ? 500 : ms, ...rest);
const realFetch = globalThis.fetch;
require(path.join(__dirname, 'electron-main.cjs'));
const blocked = globalThis.fetch;
globalThis.fetch = (url, init) => {
  if (!String(url).startsWith(process.env.NEO_SERVER + '/')) return blocked(url, init);
  if (clock.lose && init?.method !== 'PUT' && decodeURIComponent(String(url)).includes(clock.lose)) return Promise.reject(new Error('lost on the way'));
  if (clock.online && clock.cut && init?.method === 'PUT' && decodeURIComponent(String(url)).includes(clock.cut)) {
    Object.assign(clock, { cut: null, online: false });
    return realFetch(url, init).then(() => { throw new Error('the line went before the answer'); });
  }
  return clock.online ? realFetch(url, init) : Promise.reject(new Error('no network'));
};
