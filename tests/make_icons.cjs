/* Render icons/icon.svg to the PNG icons the PWA needs (node tests/make_icons.cjs).
 * __RX__ = corner radius of the plate, __SAFE__ = scale of the artwork. */
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const DIR = path.resolve(__dirname, '..', 'icons');
const svg = fs.readFileSync(path.join(DIR, 'icon.svg'), 'utf8');
const variants = [
  // name, size, corner radius (of 512), artwork scale, transparent corners
  ['icon-192.png', 192, 112, 1, true],
  ['icon-512.png', 512, 112, 1, true],
  ['icon-maskable-512.png', 512, 0, 0.74, false], // Android crops to its own shape
  ['apple-touch-icon.png', 180, 0, 0.92, false], // iOS rounds corners itself
  ['favicon-32.png', 32, 112, 1, true],
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [name, size, rx, safe, transparent] of variants) {
    const s = svg.replace(/__RX__/g, rx).replace(/__SAFE__/g, safe);
    await page.setViewportSize({ width: size, height: size });
    await page.setContent('<html><body style="margin:0;background:transparent">' +
      s.replace('<svg ', '<svg width="' + size + '" height="' + size + '" style="display:block" ') + '</body></html>');
    await page.screenshot({ path: path.join(DIR, name), omitBackground: transparent });
  }
  // Lossless PNG optimisation (same pixels, roughly half the bytes), when Pillow is available.
  try {
    require('child_process').execFileSync('python3', ['-c',
      'import sys\nfrom PIL import Image\nfor p in sys.argv[1:]:\n    Image.open(p).save(p, "PNG", optimize=True)',
      ...variants.map((v) => path.join(DIR, v[0]))]);
  } catch (e) { console.log('PNG optimisation skipped (python3 + Pillow not found)'); }
  // Scalable favicon for browsers that support it.
  fs.writeFileSync(path.join(DIR, 'favicon.svg'), svg.replace(/__RX__/g, 112).replace(/__SAFE__/g, 1));
  await browser.close();
  console.log('icons written to', DIR);
})();
