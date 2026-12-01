/* Open one file with the app's real worker code (js/decoder-worker.js), the way
 * the app does: 'open', then 'page 0'. Prints one line:
 *   OK <w>x<h> | REFUSED <message>
 * Used by tests/security.cjs, which runs it in a separate process with a time
 * and memory limit to catch hangs and crashes. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const self = globalThis;
self.self = self;
self.importScripts = (...f) => f.forEach((x) => vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', x), 'utf8'), { filename: x }));
let reply;
self.postMessage = (m) => { reply = m; };
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js/decoder-worker.js'), 'utf8'), { filename: 'decoder-worker.js' });
const b = fs.readFileSync(process.argv[2]);
const send = (msg) => { reply = null; self.onmessage({ data: msg }); return reply; };
let r = send({ id: 1, type: 'open', buffer: b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
if (r.error) { console.log('REFUSED ' + r.error); process.exit(0); }
r = send({ id: 2, type: 'page', index: 0, maxPixels: 16e6, thumbSize: 228 });
console.log(r.error ? 'REFUSED ' + r.error : 'OK ' + r.width + 'x' + r.height);
