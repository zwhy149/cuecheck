// Independent, intentionally narrow oracle for the three *repaired demo* exports.
// Node.js only. Reads the named files locally. No network, writes or app imports.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
const en = ['Hold the frame.', 'Cut to the map.', 'Keep 15 seconds for the logo.'];
const zh = ['定格。', '切至地图。', '标志保留 15 秒。'];
const times = [[0, 1600], [1600, 3100], [3200, 5200]];
function time(s, vtt) {
  const pat = vtt ? /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/ :
    /^(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/;
  const m = pat.exec(s);
  assert(m, 'Malformed timestamp ' + s);
  return ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]);
}
function readDemo(file, vtt) {
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file))
    .replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const blocks = raw.split(/\n(?:[ \t]*\n)+/);
  if (vtt) assert.match(blocks.shift() ?? '', /^WEBVTT(?:[ \t][^\n]*)?$/);
  assert.equal(blocks.length, 3, 'Expected exactly 3 cues in ' + file);
  return blocks.map((block, i) => {
    const lines = block.split('\n');
    if (!vtt) assert.match(lines.shift() ?? '', /^\d+$/, 'SRT cue ID');
    else if (!lines[0].includes('-->')) lines.shift();
    const pair = (lines.shift() ?? '').trim().split(/[ \t]+-->[ \t]+/);
    assert.equal(pair.length, 2, 'Expected a timing line in cue ' + (i + 1));
    return { span: pair.map(s => time(s, vtt)), text: lines.join('\n') };
  });
}
try {
  const files = process.argv.slice(2);
  assert.equal(files.length, 3, 'Usage: node check-exports.mjs source.srt target.vtt bilingual.srt');
  const expected = [en, zh, en.map((s, i) => s + '\n' + zh[i])];
  for (const [j, file] of files.entries()) {
    const rows = readDemo(file, j === 1);
    assert.deepEqual(rows, expected[j].map((text, i) => ({ span: times[i], text })), 'Unexpected demo export #' + (j + 1));
    console.log('OK ' + (j + 1) + ': 3 demo cues, correct times and text');
  }
  console.log('Repaired demo files match. App behavior, QA CSV and billing are not checked here.');
} catch (e) {
  console.error('FAIL: ' + e.message);
  process.exitCode = 1;
}
