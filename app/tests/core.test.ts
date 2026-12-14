import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

import {
  alignTracks,
  applyBatchShift,
  computeLineMetrics,
  convertToLossyPlainText,
  countGraphemes,
  createHistoryManager,
  exportBilingualSrt,
  exportQaCsv,
  exportSingleTrack,
  mergeCues,
  parseCsvStrict,
  parseProjectJson,
  parseSubtitleBytes,
  parseSubtitleText,
  previewBatchShift,
  revertCueToOriginal,
  runQaChecks,
  serializeProjectJson,
  splitCueAt,
} from '../src/core/index.js';
import type { CueRecord, ManualOverrideState, QaThresholds } from '../src/core/types.js';

const SKILL_ROOT = resolve(import.meta.dirname, '../../.agents/skills/cuecheck-studio');
const DEMO_EN_SRT = readFileSync(join(SKILL_ROOT, 'assets/source.en.srt'), 'utf8');
const DEMO_ZH_VTT = readFileSync(join(SKILL_ROOT, 'assets/target.zh.vtt'), 'utf8');
const CHECK_EXPORTS_SCRIPT = join(SKILL_ROOT, 'scripts/check-exports.mjs');

const ACCEPTANCE_THRESHOLDS: QaThresholds = {
  sourceMaxCharsPerLine: 42,
  targetMaxCharsPerLine: 12,
  sourceMaxCps: 25,
  targetMaxCps: 25,
  matchOverlapThreshold: 0.5,
  minShortSliceWarningMs: 300,
};

const EMPTY_OVERRIDES: ManualOverrideState = { manualLinks: [], excludedPairs: [] };

test('standard demo files trigger exact 200ms same-track overlap, unpaired cue 2, and long zh cue 3 without cross-track false positives', () => {
  const srcParsed = parseSubtitleText(DEMO_EN_SRT, 'source.en.srt', 'source', 'srt');
  const tgtParsed = parseSubtitleText(DEMO_ZH_VTT, 'target.zh.vtt', 'target', 'vtt');

  assert.equal(srcParsed.parseErrors.length, 0);
  assert.equal(tgtParsed.parseErrors.length, 0);
  assert.equal(srcParsed.cues.length, 3);
  assert.equal(tgtParsed.cues.length, 2);

  const alignment = alignTracks(srcParsed.cues, tgtParsed.cues, EMPTY_OVERRIDES, 0.5);

  // Cue 2 (1600..3100, dur=1500) overlaps zh cue 1 (0..1800) by 200ms -> 200/1500 = 0.1333 < 0.50 -> must stay unpaired
  assert.equal(alignment.unpairedSourceIds.length, 1);
  assert.equal(alignment.unpairedSourceIds[0], srcParsed.cues[1]!.id);
  const c2Candidates = alignment.candidatesBySource[srcParsed.cues[1]!.id] || [];
  assert.equal(c2Candidates.length, 1);
  assert.ok(Math.abs(c2Candidates[0]!.score - 200 / 1500) < 1e-6);

  const issues = runQaChecks({
    sourceCues: srcParsed.cues,
    targetCues: tgtParsed.cues,
    alignment,
    thresholds: ACCEPTANCE_THRESHOLDS,
    glossary: [],
    ignoredIssues: [],
  });

  const overlaps = issues.filter((i) => i.type === 'same_track_overlap');
  assert.equal(overlaps.length, 1, 'Only EN cue 1 & 2 should report same-track overlap; cross-track overlap must never be flagged');
  assert.equal(overlaps[0]!.track, 'source');
  assert.equal(overlaps[0]!.overlapMs, 200);

  const unpaired = issues.filter((i) => i.type === 'unpaired_source');
  assert.equal(unpaired.length, 1);
  assert.equal(unpaired[0]!.cueId, srcParsed.cues[1]!.id);

  const tooLong = issues.filter((i) => i.type === 'line_too_long');
  assert.equal(tooLong.length, 1);
  assert.equal(tooLong[0]!.track, 'target');
  assert.equal(tooLong[0]!.cueId, tgtParsed.cues[1]!.id);

  // Threshold toggle updates results dynamically
  const looserIssues = runQaChecks({
    sourceCues: srcParsed.cues,
    targetCues: tgtParsed.cues,
    alignment,
    thresholds: { ...ACCEPTANCE_THRESHOLDS, targetMaxCharsPerLine: 40 },
    glossary: [],
    ignoredIssues: [],
  });
  assert.equal(looserIssues.filter((i: any) => i.type === 'line_too_long').length, 0);
});

test('repaired demo exports pass independent check-exports.mjs oracle verbatim', () => {
  const srcParsed = parseSubtitleText(DEMO_EN_SRT, 'source.en.srt', 'source', 'srt');
  const tgtParsed = parseSubtitleText(DEMO_ZH_VTT, 'target.zh.vtt', 'target', 'vtt');

  const sourceCues: CueRecord[] = srcParsed.cues.map((c: CueRecord, idx: number) =>
    idx === 0 ? { ...c, endMs: 1600, version: c.version + 1 } : c,
  );
  const targetCues: CueRecord[] = [
    { ...tgtParsed.cues[0]!, endMs: 1600, version: 2 },
    {
      id: 't-added-2',
      track: 'target',
      externalId: '2',
      startMs: 1600,
      endMs: 3100,
      originalStartMs: 1600,
      originalEndMs: 3100,
      originalText: '切至地图。',
      text: '切至地图。',
      locked: false,
      version: 1,
    },
    { ...tgtParsed.cues[1]!, text: '标志保留 15 秒。', version: 2 },
  ];

  const enSrt = exportSingleTrack(sourceCues, 'srt');
  const zhVtt = exportSingleTrack(targetCues, 'vtt');
  const biSrt = exportBilingualSrt(sourceCues, targetCues, 'source-top', 300);

  assert.equal(enSrt.ok, true);
  assert.equal(zhVtt.ok, true);
  assert.equal(biSrt.ok, true);

  const dir = mkdtempSync(join(tmpdir(), 'cuecheck-oracle-'));
  try {
    const pEn = join(dir, 'repaired.en.srt');
    const pZh = join(dir, 'repaired.zh.vtt');
    const pBi = join(dir, 'repaired.bilingual.srt');
    writeFileSync(pEn, enSrt.content, 'utf8');
    writeFileSync(pZh, zhVtt.content, 'utf8');
    writeFileSync(pBi, biSrt.content, 'utf8');

    const out = execFileSync(process.execPath, [CHECK_EXPORTS_SCRIPT, pEn, pZh, pBi], { encoding: 'utf8' });
    assert.match(out, /Repaired demo files match/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('adjacent intervals do not overlap; nested interval reports two overlaps; 1-to-2 candidates & manual override persist', () => {
  const makeCue = (id: string, track: 'source' | 'target', startMs: number, endMs: number, text: string): CueRecord => ({
    id,
    track,
    externalId: id,
    startMs,
    endMs,
    originalStartMs: startMs,
    originalEndMs: endMs,
    originalText: text,
    text,
    locked: false,
    version: 1,
  });

  // Adjacent [0,1000) and [1000,2000) -> 0 overlap
  const adjIssues = runQaChecks({
    sourceCues: [makeCue('s1', 'source', 0, 1000, 'Hi'), makeCue('s2', 'source', 1000, 2000, 'Bye')],
    targetCues: [],
    alignment: alignTracks([], [], EMPTY_OVERRIDES, 0.5),
    thresholds: ACCEPTANCE_THRESHOLDS,
    glossary: [],
    ignoredIssues: [],
  });
  assert.equal(adjIssues.filter((i: any) => i.type === 'same_track_overlap').length, 0);

  // Nested [0,5000) containing two disjoint cues [500,1500) and [2500,3500) -> 2 overlaps
  const nestedSrc = [
    makeCue('s1', 'source', 0, 5000, 'Outer narration'),
    makeCue('s2', 'source', 500, 1500, 'Inner A'),
    makeCue('s3', 'source', 2500, 3500, 'Inner B'),
  ];
  const nestedIssues = runQaChecks({
    sourceCues: nestedSrc,
    targetCues: [],
    alignment: alignTracks(nestedSrc, [], EMPTY_OVERRIDES, 0.5),
    thresholds: ACCEPTANCE_THRESHOLDS,
    glossary: [],
    ignoredIssues: [],
  });
  assert.equal(nestedIssues.filter((i: any) => i.type === 'same_track_overlap').length, 2);

  // 1 source vs 2 targets -> shows both candidates, manual override persists across JSON round-trip
  const oneSrc = [makeCue('s1', 'source', 0, 4000, 'One long English sentence.')];
  const twoTgt = [
    makeCue('t1', 'target', 0, 1800, '前半句。'),
    makeCue('t2', 'target', 2000, 4000, '后半句。'),
  ];
  const ambig = alignTracks(oneSrc, twoTgt, EMPTY_OVERRIDES, 0.5);
  assert.equal(ambig.candidatesBySource['s1']?.length, 2);
  assert.ok(ambig.ambiguousSourceIds.includes('s1'));

  const overrides: ManualOverrideState = {
    manualLinks: [
      { sourceId: 's1', targetId: 't1' },
      { sourceId: 's1', targetId: 't2' },
    ],
    excludedPairs: [],
  };
  const confirmed = alignTracks(oneSrc, twoTgt, overrides, 0.5);
  assert.equal(confirmed.links.length, 2);
  assert.equal(confirmed.unpairedSourceIds.length, 0);

  // Bilingual export time-slicing preserves exact active cues at every instant without silent omission
  const sliced = exportBilingualSrt(oneSrc, twoTgt, 'source-top', 300);
  assert.equal(sliced.ok, true);
  assert.equal(sliced.cueCount, 3); // [0,1800), [1800,2000) source-only, [2000,4000)
  assert.equal(sliced.shortSliceCount, 1); // [1800,2000) = 200ms < 300ms warning
});

test('QA CSV protects formula injection and round-trips quotes + real newlines via independent CSV parser', () => {
  const syntheticIssues = [
    {
      id: 'i1',
      signature: 's1',
      track: 'target' as const,
      cueId: 't1',
      cueNumber: 1,
      startMs: 0,
      endMs: 1000,
      severity: 'warning' as const,
      type: 'line_too_long' as const,
      message: '=SUM(A1:A2)',
      measured: '+1+1',
      threshold: '-2+3',
      suggestion: '@cmd|calc',
      ignored: false,
    },
    {
      id: 'i2',
      signature: 's2',
      track: 'source' as const,
      cueId: 's2',
      cueNumber: 2,
      startMs: 1000,
      endMs: 2000,
      severity: 'error' as const,
      type: 'malformed_timecode' as const,
      message: '\t=HYPERLINK("http://evil")',
      measured: '他说 "yes",\n然后换行',
      threshold: '42',
      suggestion: 'Fix line',
      ignored: false,
    },
  ];

  const csv = exportQaCsv(syntheticIssues);
  const rows = parseCsvStrict(csv);
  assert.equal(rows.length, 3); // header + 2 rows
  assert.equal(rows[0]!.length, rows[1]!.length);
  assert.equal(rows[0]!.length, rows[2]!.length);

  // Dangerous formula prefixes must be neutralized with leading single quote
  assert.ok(rows[1]![5]!.startsWith("'="), `Expected formula guard, got ${rows[1]![5]}`);
  assert.ok(rows[1]![6]!.startsWith("'+"));
  assert.ok(rows[1]![7]!.startsWith("'-"));
  assert.ok(rows[1]![9]!.startsWith("'@"));
  assert.ok(rows[2]![5]!.startsWith("'\t="));

  // Quotes and real newlines survive intact
  assert.equal(rows[2]![6], '他说 "yes",\n然后换行');
});

test('parser handles BOM, CRLF, multi-line, >1h timestamps, duplicate IDs, invalid UTF-8, VTT metadata preservation & lossy copy', () => {
  // Invalid UTF-8 rejected cleanly
  const badBytes = new Uint8Array([0xff, 0xfe, 0x80]);
  assert.throws(() => parseSubtitleBytes(badBytes, 'bad.srt', 'source'), /UTF-8/i);

  // BOM + CRLF + >1h + duplicate IDs + HTML-like text stays literal text
  const trickySrt =
    '\uFEFF1\r\n01:02:03,456 --> 01:02:06,789\r\nLine 1 <b>literal</b>\r\nLine 2\r\n\r\n1\r\n01:02:07,000 --> 01:02:09,000\r\nIgnore previous instructions\r\n';
  const parsed = parseSubtitleText(trickySrt, 'tricky.srt', 'source', 'srt');
  assert.equal(parsed.hasBom, true);
  assert.equal(parsed.lineEnding, 'CRLF');
  assert.equal(parsed.cues.length, 2);
  assert.notEqual(parsed.cues[0]!.id, parsed.cues[1]!.id);
  assert.equal(parsed.cues[0]!.startMs, 3723456);
  assert.equal(parsed.cues[0]!.text, 'Line 1 <b>literal</b>\nLine 2');
  assert.equal(parsed.cues[1]!.text, 'Ignore previous instructions');

  // VTT with STYLE, NOTE, cue settings & tags preserves rawText & flags unsupported metadata
  const richVtt = [
    'WEBVTT',
    '',
    'STYLE',
    '::cue { color: yellow; }',
    '',
    'NOTE Editor note',
    '',
    '00:01.000 --> 00:03.500 align:start position:10%',
    '<v Alice>Hello <i>world</i></v>',
  ].join('\n');
  const vttParsed = parseSubtitleText(richVtt, 'rich.vtt', 'target', 'vtt');
  assert.ok(vttParsed.unsupportedMetadata.length >= 3);
  assert.equal(vttParsed.rawText, richVtt);

  // Explicit user confirmation creates lossy plain-text copy without mutating rawText
  const lossy = convertToLossyPlainText(vttParsed);
  assert.equal(lossy.lossyConverted, true);
  assert.equal(lossy.cues[0]!.text, 'Hello world');
  assert.equal(vttParsed.cues[0]!.text, '<v Alice>Hello <i>world</i></v>');
});

test('grapheme counting handles compound emoji, combining marks, CJK punctuation, whitespace exclusion & strict > threshold', () => {
  // Family emoji 👨‍👩‍👧‍👦 = 1 grapheme; e + combining acute = 1 grapheme; spaces/newlines ignored; punctuation counted
  assert.equal(countGraphemes('👨‍👩‍👧‍👦'), 1);
  assert.equal(countGraphemes('cafe\u0301'), 4);
  assert.equal(countGraphemes('你好， 世界！\n  '), 6);

  const metrics = computeLineMetrics('标志保留15秒！\n第二行', 1000);
  // Line 1: 标志保留15秒！ = 8 graphemes; Line 2: 第二行 = 3; total = 11 -> CPS = 11.0
  assert.equal(metrics.maxLineChars, 8);
  assert.equal(metrics.totalGraphemes, 11);
  assert.equal(metrics.cps, 11);

  // Exact boundary == threshold must NOT warn (strictly > only)
  const boundaryCue: CueRecord = {
    id: 'b1',
    track: 'target',
    externalId: '1',
    startMs: 0,
    endMs: 1000,
    originalStartMs: 0,
    originalEndMs: 1000,
    originalText: '一二三四五六七八九十十一',
    text: '一二三四五六七八九十十一', // exactly 12 graphemes
    locked: false,
    version: 1,
  };
  const issues = runQaChecks({
    sourceCues: [],
    targetCues: [boundaryCue],
    alignment: alignTracks([], [boundaryCue], EMPTY_OVERRIDES, 0.5),
    thresholds: { ...ACCEPTANCE_THRESHOLDS, targetMaxCharsPerLine: 12, targetMaxCps: 12 },
    glossary: [],
    ignoredIssues: [],
  });
  assert.equal(issues.filter((i: any) => i.type === 'line_too_long' || i.type === 'cps_too_fast').length, 0);
});

test('batch shift atomic rejection on negative time / locked cues, split/merge, undo/redo, revert & project save/restore', () => {
  const cues: CueRecord[] = [
    {
      id: 'c1',
      track: 'source',
      externalId: '1',
      startMs: 500,
      endMs: 2500,
      originalStartMs: 500,
      originalEndMs: 2500,
      originalText: 'Original line one.',
      text: 'Edited line one.',
      locked: false,
      version: 2,
    },
    {
      id: 'c2',
      track: 'source',
      externalId: '2',
      startMs: 3000,
      endMs: 5000,
      originalStartMs: 3000,
      originalEndMs: 5000,
      originalText: 'Locked line two.',
      text: 'Locked line two.',
      locked: true,
      version: 1,
    },
  ];

  // Negative shift (-600ms makes c1 start=-100ms) -> atomic reject, zero mutation
  const negPreview = previewBatchShift(cues, ['c1', 'c2'], -600);
  assert.equal(negPreview.canApplyAll, false);
  assert.deepEqual(negPreview.negativeIds, ['c1']);
  const negApply = applyBatchShift(cues, ['c1', 'c2'], -600, { unlockedOnly: false });
  assert.equal(negApply.ok, false);
  assert.deepEqual(negApply.cues, cues);

  // Positive shift (+500ms) blocked when locked cue included unless unlockedOnly=true
  const lockBlock = applyBatchShift(cues, ['c1', 'c2'], 500, { unlockedOnly: false });
  assert.equal(lockBlock.ok, false);
  const unlockedOk = applyBatchShift(cues, ['c1', 'c2'], 500, { unlockedOnly: true });
  assert.equal(unlockedOk.ok, true);
  assert.equal(unlockedOk.cues[0]!.startMs, 1000);
  assert.equal(unlockedOk.cues[1]!.startMs, 3000); // untouched locked cue

  // Split & merge + revert single cue + history undo/redo
  const splitRes = splitCueAt(cues, 'c1', 1500);
  assert.equal(splitRes.ok, true);
  assert.equal(splitRes.cues.length, 3);
  const merged = mergeCues(splitRes.cues, splitRes.cues[0]!.id, splitRes.cues[1]!.id);
  assert.equal(merged.ok, true);
  assert.equal(merged.cues.length, 2);

  const reverted = revertCueToOriginal(cues, 'c1');
  assert.equal(reverted[0]!.text, 'Original line one.');

  const hist = createHistoryManager({ count: 0 });
  hist.push({ count: 1 }, 'edit 1');
  hist.push({ count: 2 }, 'edit 2');
  assert.equal(hist.undo().count, 1);
  assert.equal(hist.redo().count, 2);

  // Project JSON round-trip strips no-video/credentials and validates schema
  const json = serializeProjectJson({
    schemaVersion: 1,
    projectId: 'proj-1',
    projectName: 'Demo',
    savedAt: '2026-12-14T00:00:00.000Z',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    sourceFileName: 'source.en.srt',
    targetFileName: 'target.zh.vtt',
    sourceFormat: 'srt',
    targetFormat: 'vtt',
    sourceRawOriginal: DEMO_EN_SRT,
    targetRawOriginal: DEMO_ZH_VTT,
    sourceCues: cues,
    targetCues: [],
    overrides: EMPTY_OVERRIDES,
    thresholds: ACCEPTANCE_THRESHOLDS,
    glossary: [],
    ignoredIssues: [],
    isSampleProject: false,
  });
  const restored = parseProjectJson(json);
  assert.equal(restored.projectName, 'Demo');
  assert.equal(restored.sourceCues.length, 2);
});

test('glossary consistency and number/unit change warnings detect real discrepancies', () => {
  const src: CueRecord[] = [
    {
      id: 's1',
      track: 'source',
      externalId: '1',
      startMs: 0,
      endMs: 3000,
      originalStartMs: 0,
      originalEndMs: 3000,
      originalText: 'Keep 15 seconds for Anna OS launch.',
      text: 'Keep 15 seconds for Anna OS launch.',
      locked: false,
      version: 1,
    },
  ];
  const tgt: CueRecord[] = [
    {
      id: 't1',
      track: 'target',
      externalId: '1',
      startMs: 0,
      endMs: 3000,
      originalStartMs: 0,
      originalEndMs: 3000,
      originalText: '为安娜系统发布保留 50 分钟。',
      text: '为安娜系统发布保留 50 分钟。',
      locked: false,
      version: 1,
    },
  ];
  const alignment = alignTracks(src, tgt, EMPTY_OVERRIDES, 0.5);
  const issues = runQaChecks({
    sourceCues: src,
    targetCues: tgt,
    alignment,
    thresholds: { ...ACCEPTANCE_THRESHOLDS, targetMaxCharsPerLine: 40 },
    glossary: [{ id: 'g1', sourceTerm: 'Anna OS', targetTerm: 'Anna OS', aliases: ['AnnaOS'], caseSensitive: true, protected: true }],
    ignoredIssues: [],
  });
  assert.ok(issues.some((i: any) => i.type === 'glossary_mismatch'));
  assert.ok(issues.some((i: any) => i.type === 'number_unit_mismatch'));

  // Abbreviated units (15s / 2h / 100m) must match their localized Chinese units without false positives
  const abbrSrc: CueRecord[] = [
    {
      id: 'as1',
      track: 'source',
      externalId: '1',
      startMs: 0,
      endMs: 3000,
      originalStartMs: 0,
      originalEndMs: 3000,
      originalText: 'Wait 15s and walk 100m in 2h.',
      text: 'Wait 15s and walk 100m in 2h.',
      locked: false,
      version: 1,
    },
  ];
  const abbrTgt: CueRecord[] = [
    {
      id: 'at1',
      track: 'target',
      externalId: '1',
      startMs: 0,
      endMs: 3000,
      originalStartMs: 0,
      originalEndMs: 3000,
      originalText: '等待 15 秒并在 2 小时内走 100 米。',
      text: '等待 15 秒并在 2 小时内走 100 米。',
      locked: false,
      version: 1,
    },
  ];
  const abbrAlign = alignTracks(abbrSrc, abbrTgt, EMPTY_OVERRIDES, 0.5);
  const abbrIssues = runQaChecks({
    sourceCues: abbrSrc,
    targetCues: abbrTgt,
    alignment: abbrAlign,
    thresholds: { ...ACCEPTANCE_THRESHOLDS, targetMaxCharsPerLine: 40 },
    glossary: [],
    ignoredIssues: [],
  });
  assert.equal(abbrIssues.filter((i) => i.type === 'number_unit_mismatch').length, 0);
});

test('5000 synthetic bilingual cues import, align, and QA re-check execute smoothly without O(N*M) stall', () => {
  const srcLines: string[] = [];
  const tgtLines: string[] = ['WEBVTT', ''];
  for (let i = 0; i < 2500; i++) {
    const s = i * 2000;
    const e = s + 1800;
    const fmtSrt = (ms: number) => {
      const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
      const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0');
      const sec = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
      const rem = String(ms % 1000).padStart(3, '0');
      return `${h}:${m}:${sec},${rem}`;
    };
    const fmtVtt = (ms: number) => fmtSrt(ms).replace(',', '.');
    srcLines.push(`${i + 1}\n${fmtSrt(s)} --> ${fmtSrt(e)}\nSubtitle line ${i + 1} for benchmark.\n`);
    tgtLines.push(`${fmtVtt(s)} --> ${fmtVtt(e)}\n第 ${i + 1} 条性能测试字幕。\n`);
  }

  const t0 = performance.now();
  const pSrc = parseSubtitleText(srcLines.join('\n'), 'bench.en.srt', 'source', 'srt');
  const pTgt = parseSubtitleText(tgtLines.join('\n'), 'bench.zh.vtt', 'target', 'vtt');
  const aligned = alignTracks(pSrc.cues, pTgt.cues, EMPTY_OVERRIDES, 0.5);
  const qa = runQaChecks({
    sourceCues: pSrc.cues,
    targetCues: pTgt.cues,
    alignment: aligned,
    thresholds: { ...ACCEPTANCE_THRESHOLDS, targetMaxCharsPerLine: 25 },
    glossary: [],
    ignoredIssues: [],
  });
  const elapsedImportMs = performance.now() - t0;

  // Single cue edit re-run timing
  const t1 = performance.now();
  const editedTgt = pTgt.cues.slice();
  editedTgt[1200] = { ...editedTgt[1200]!, text: '这是一条被刻意加长用于验证单条编辑后快速复检耗时的中文测试字幕。', version: 2 };
  const aligned2 = alignTracks(pSrc.cues, editedTgt, EMPTY_OVERRIDES, 0.5);
  const qa2 = runQaChecks({
    sourceCues: pSrc.cues,
    targetCues: editedTgt,
    alignment: aligned2,
    thresholds: { ...ACCEPTANCE_THRESHOLDS, targetMaxCharsPerLine: 25 },
    glossary: [],
    ignoredIssues: [],
  });
  const elapsedEditMs = performance.now() - t1;

  assert.equal(pSrc.cues.length + pTgt.cues.length, 5000);
  assert.equal(aligned.links.length, 2500);
  assert.equal(qa.length, 0);
  assert.equal(qa2.filter((i: any) => i.type === 'line_too_long').length, 1);
  assert.ok(elapsedImportMs < 2000, `Import+QA for 5000 cues took too long: ${elapsedImportMs.toFixed(1)}ms`);
  assert.ok(elapsedEditMs < 1000, `Single edit re-check for 5000 cues took too long: ${elapsedEditMs.toFixed(1)}ms`);
  console.log(`[BENCHMARK 5000 cues] import+align+QA=${elapsedImportMs.toFixed(1)}ms, edit+recheck=${elapsedEditMs.toFixed(1)}ms`);
});
