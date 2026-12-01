/* Hostile-input test: every file must be refused with a message or opened,
 * within the time limit and without crashing (no hang, no out-of-memory).
 *   python3 tests/make_samples.py
 *   node tests/security.cjs            # crafted files + 1200 fuzzed files
 *   node tests/security.cjs 200        # fewer fuzzed files
 * Each file runs in its own process (1 GB heap, 15 s). */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');

const FIX = path.join(__dirname, 'fixtures');
const MAL = path.join(FIX, 'malicious');
const FUZZ = path.join(os.tmpdir(), 'tiff-viewer-fuzz');
const FUZZ_COUNT = Number(process.argv[2] || 1200);
const LIMIT_MS = 15000;

// Crafted files and what must happen (refused, or opened safely).
const EXPECT = {
  'ifd_loop.tif': /REFUSED .*berputar/, 'ifd_ping_pong.tif': /REFUSED .*berputar/,
  'subifd_self.tif': /REFUSED/, 'tag_count_huge.tif': /REFUSED .*lebih besar dari file/,
  'huge_rgb_30k.tif': /REFUSED .*terlalu besar/, 'huge_1bit_100k.tif': /REFUSED .*terlalu besar/,
  'zero_dims.tif': /REFUSED/, 'lzw_no_eoi.tif': /^(OK|REFUSED)/, 'strip_offset_outside.tif': /^(OK|REFUSED)/,
  'truncated.tif': /^(OK|REFUSED)/,
};

// Deterministic fuzzing: corrupt valid fixtures (byte flips, "interesting"
// 32-bit values, truncation), mostly in the header/IFD area.
function makeFuzz() {
  fs.mkdirSync(FUZZ, { recursive: true });
  let seed = 1234;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) >>> 0; return seed % n; };
  const srcs = fs.readdirSync(FIX).filter((f) => f.endsWith('.tif') && f !== 'big_g4.tif' && f !== 'not_a_tiff.tif');
  const per = Math.ceil(FUZZ_COUNT / srcs.length), files = [];
  for (const s of srcs) {
    const data = fs.readFileSync(path.join(FIX, s));
    for (let k = 0; k < per && files.length < FUZZ_COUNT; k++) {
      let b = Buffer.from(data);
      const area = Math.min(b.length, 4096);
      if (k % 3 === 0) for (let i = 0, n = 1 + rnd(8); i < n; i++) b[rnd(rnd(5) ? area : b.length)] = rnd(256);
      else if (k % 3 === 1) for (let i = 0, n = 1 + rnd(4); i < n; i++) b.writeUInt32LE([0, 1, 8, 0x10000, 0x7fffffff, 0xffffffff, b.length][rnd(7)], rnd(area - 4));
      else b = b.subarray(0, 8 + rnd(b.length - 8));
      const f = path.join(FUZZ, s.replace('.tif', '') + '_' + k + '.tif');
      fs.writeFileSync(f, b);
      files.push(f);
    }
  }
  return files;
}

function run(file) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, ['--max-old-space-size=1024', path.join(__dirname, 'decode_one.cjs'), file]);
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => p.kill('SIGKILL'), LIMIT_MS);
    p.on('close', (code, sig) => {
      clearTimeout(timer);
      const line = out.trim().split('\n').pop() || '';
      const verdict = /heap out of memory|Allocation failed/.test(out) ? 'OOM (out of memory)'
        : sig === 'SIGKILL' ? 'HANG (> ' + LIMIT_MS / 1000 + ' s)' : sig || code ? 'CRASH (' + (sig || 'exit ' + code) + ')' : line;
      resolve({ file: path.basename(file), verdict, ms: Date.now() - t0 });
    });
  });
}

async function pool(items, n, fn) {
  const res = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const j = i++; res[j] = await fn(items[j]); } }));
  return res;
}

(async () => {
  let failures = 0;
  const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failures++; };
  console.log('== Crafted hostile files');
  for (const [name, re] of Object.entries(EXPECT)) {
    const r = await run(path.join(MAL, name));
    check(re.test(r.verdict), name.padEnd(26) + ' ' + r.verdict.slice(0, 90) + ' (' + r.ms + ' ms)');
  }
  console.log('\n== Fuzzing ' + FUZZ_COUNT + ' corrupted files');
  const results = await pool(makeFuzz(), Math.max(2, os.cpus().length), run);
  const tally = {};
  for (const r of results) { const k = r.verdict.split(' ')[0]; tally[k] = (tally[k] || 0) + 1; }
  console.log('  ' + JSON.stringify(tally));
  const bad = results.filter((r) => !/^(OK|REFUSED)/.test(r.verdict));
  bad.slice(0, 10).forEach((r) => console.log('    ' + r.file + ': ' + r.verdict.slice(0, 100)));
  check(bad.length === 0, 'every fuzzed file refused or opened (no hang / crash): ' + bad.length + ' bad');
  console.log(failures ? '\n' + failures + ' FAILED' : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();
