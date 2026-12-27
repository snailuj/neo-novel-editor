// Draws the home-screen icons of the phone browser's two pages from build/icon.png, into
// web/icons/. Run it again only when build/icon.png changes; the pictures are committed.
//   node tools/web-icons.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const root = path.join(import.meta.dirname, '..');
/** The icon's own ground at its edge, behind it where a phone paints transparency black or white. */
const GROUND = '#031018';

/** In the page: the icon at `px`, on `ground` when given, with a ticked gold disc for the quick note. */
async function draw({ source, px, ground, tick, line }) {
  const icon = new Image();
  icon.src = source;
  await icon.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: px, height: px });
  const pen = canvas.getContext('2d');
  if (ground) {
    pen.fillStyle = ground;
    pen.fillRect(0, 0, px, px);
  }
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(icon, 0, 0, px, px);
  if (tick) {
    pen.scale(px / 100, px / 100); // the rest is in hundredths of the icon
    pen.beginPath();
    pen.arc(70, 70, 27, 0, 2 * Math.PI);
    pen.fillStyle = '#e8c67e';
    pen.fill();
    pen.lineWidth = 3;
    pen.strokeStyle = line;
    pen.stroke();
    pen.beginPath();
    pen.moveTo(56, 70);
    pen.lineTo(66, 80);
    pen.lineTo(84, 60);
    pen.lineWidth = 9;
    pen.lineCap = pen.lineJoin = 'round';
    pen.stroke();
  }
  canvas.style.display = 'block';
  document.body.replaceChildren(canvas);
}

const source = `data:image/png;base64,${(await readFile(path.join(root, 'build', 'icon.png'))).toString('base64')}`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
await page.setContent('<body style="margin:0">');
for (const [name, tick] of [['app', false], ['capture', true]]) {
  // 180 is Apple's, which wants no transparency
  for (const [px, ground] of [[180, GROUND], [192], [512]]) {
    await page.evaluate(draw, { source, px, ground, tick, line: GROUND });
    // a screenshot, not the canvas's own PNG: with a ground it has no alpha channel at all
    await page.locator('canvas').screenshot({ path: path.join(root, 'web', 'icons', `${name}-${px}.png`), omitBackground: !ground });
  }
}
await browser.close();
console.log(JSON.stringify({ event: 'web.icons', out: path.join(root, 'web', 'icons') }));
