import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildAiRequestPayload,
  estimateAiEnergy,
  validateAiResponse,
} from '../src/core/index.js';
import type { CueRecord } from '../src/core/types.js';

const sampleSrc: CueRecord[] = [
  {
    id: 'src-1',
    track: 'source',
    externalId: '1',
    startMs: 0,
    endMs: 1600,
    originalStartMs: 0,
    originalEndMs: 1600,
    originalText: 'Hold the frame.',
    text: 'Hold the frame.',
    locked: false,
    version: 1,
  },
  {
    id: 'src-2',
    track: 'source',
    externalId: '2',
    startMs: 1600,
    endMs: 3100,
    originalStartMs: 1600,
    originalEndMs: 3100,
    originalText: 'Cut to the map.',
    text: 'Cut to the map.',
    locked: false,
    version: 1,
  },
  {
    id: 'src-3',
    track: 'source',
    externalId: '3',
    startMs: 3200,
    endMs: 5200,
    originalStartMs: 3200,
    originalEndMs: 5200,
    originalText: 'Keep 15 seconds for the Anna OS logo.',
    text: 'Keep 15 seconds for the Anna OS logo.',
    locked: false,
    version: 1,
  },
];

const sampleTgt: CueRecord[] = [
  {
    id: 'tgt-1',
    track: 'target',
    externalId: '1',
    startMs: 0,
    endMs: 1600,
    originalStartMs: 0,
    originalEndMs: 1600,
    originalText: '定格。',
    text: '定格。',
    locked: false,
    version: 1,
  },
  {
    id: 'tgt-3',
    track: 'target',
    externalId: '3',
    startMs: 3200,
    endMs: 5200,
    originalStartMs: 3200,
    originalEndMs: 5200,
    originalText: '请为片尾出现的 Anna OS 品牌标志预留整整 15 秒的展示时间。',
    text: '请为片尾出现的 Anna OS 品牌标志预留整整 15 秒的展示时间。',
    locked: false,
    version: 1,
  },
];

test('buildAiRequestPayload strips filenames, paths, timecodes, full project, and defaults to NO adjacent context', () => {
  const { envelope, guardContext } = buildAiRequestPayload({
    mode: 'shorten',
    selectedTargetCueIds: ['tgt-3'],
    sourceCues: sampleSrc,
    targetCues: sampleTgt,
    links: [
      { sourceId: 'src-1', targetId: 'tgt-1', mode: 'auto', score: 1, overlapMs: 1600 },
      { sourceId: 'src-3', targetId: 'tgt-3', mode: 'auto', score: 1, overlapMs: 2000 },
    ],
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    uiLanguage: 'zh-CN',
    maxChars: 16,
    glossary: [{ id: 'g1', sourceTerm: 'Anna OS', targetTerm: 'Anna OS', aliases: [], caseSensitive: true, protected: true }],
    includeAdjacentContext: false,
    projectVersion: 5,
    glossaryVersion: 1,
  });

  const serialized = JSON.stringify(envelope);
  assert.equal(envelope.items.length, 1);
  assert.equal(envelope.items[0]!.contextBefore, undefined);
  assert.equal(envelope.items[0]!.contextAfter, undefined);
  assert.ok(!serialized.includes('3200'), 'Must never include raw millisecond timecodes');
  assert.ok(!serialized.includes('Hold the frame'), 'Must never include unselected cues when context is off');
  assert.ok(envelope.items[0]!.protectedTerms.includes('Anna OS'));
  assert.ok(guardContext.itemsByOpaqueId[envelope.items[0]!.id]);

  // Energy estimation stays transparent and flags >20 for extra modal confirmation
  const estSmall = estimateAiEnergy(envelope);
  assert.ok(estSmall.estimatedEnergy >= 1 && estSmall.estimatedEnergy <= 5);
  assert.equal(estSmall.requiresHighCostModal, false);
});

test('validateAiResponse rejects 15->50 numeric mutation, modified protected term, sign change, unknown/duplicate/missing IDs, extra fields, non-JSON, truncation & stale edits', () => {
  const { envelope, guardContext } = buildAiRequestPayload({
    mode: 'shorten',
    selectedTargetCueIds: ['tgt-3'],
    sourceCues: sampleSrc,
    targetCues: sampleTgt,
    links: [{ sourceId: 'src-3', targetId: 'tgt-3', mode: 'auto', score: 1, overlapMs: 2000 }],
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    uiLanguage: 'zh-CN',
    maxChars: 18,
    glossary: [{ id: 'g1', sourceTerm: 'Anna OS', targetTerm: 'Anna OS', aliases: [], caseSensitive: true, protected: true }],
    includeAdjacentContext: false,
    projectVersion: 10,
    glossaryVersion: 2,
  });

  const opaqueId = envelope.items[0]!.id;
  const currentState = {
    projectVersion: 10,
    glossaryVersion: 2,
    cueVersions: { 'tgt-3': 1 },
  };

  // 1. Valid response accepted cleanly
  const validOut = validateAiResponse({
    rawText: JSON.stringify({
      items: [{ id: opaqueId, candidate: 'Anna OS 标志保留 15 秒。', needsReview: false, reason: '精简表达并保留 15 秒与品牌名。' }],
    }),
    stopReason: 'endTurn',
    guardContext,
    currentState,
  });
  assert.equal(validOut.ok, true);
  assert.equal(validOut.proposals[0]!.valid, true);

  // 2. Number changed from 15 -> 50 MUST be rejected
  const badNum = validateAiResponse({
    rawText: JSON.stringify({
      items: [{ id: opaqueId, candidate: 'Anna OS 标志保留 50 秒。', needsReview: false, reason: '缩短' }],
    }),
    stopReason: 'endTurn',
    guardContext,
    currentState,
  });
  assert.equal(badNum.proposals[0]!.valid, false);
  assert.ok(badNum.proposals[0]!.rejectedReasons.some((r: string) => /number|数字/i.test(r)));

  // 3. Protected proper noun modified MUST be rejected
  const badTerm = validateAiResponse({
    rawText: JSON.stringify({
      items: [{ id: opaqueId, candidate: '安娜标志保留 15 秒。', needsReview: false, reason: '缩短' }],
    }),
    stopReason: 'endTurn',
    guardContext,
    currentState,
  });
  assert.equal(badTerm.proposals[0]!.valid, false);
  assert.ok(badTerm.proposals[0]!.rejectedReasons.some((r: string) => /term|专名|术语/i.test(r)));

  // 4. Number sign changed (+15 -> -15) MUST be rejected
  const badSign = validateAiResponse({
    rawText: JSON.stringify({
      items: [{ id: opaqueId, candidate: 'Anna OS 标志保留 -15 秒。', needsReview: false, reason: '缩短' }],
    }),
    stopReason: 'endTurn',
    guardContext,
    currentState,
  });
  assert.equal(badSign.proposals[0]!.valid, false);

  // 5. Unknown ID / duplicate ID / missing item / extra field / non-JSON / truncated stopReason -> entire response rejected
  for (const badCase of [
    { rawText: JSON.stringify({ items: [{ id: 'unknown-99', candidate: 'x', needsReview: false, reason: 'x' }] }), stopReason: 'endTurn' },
    {
      rawText: JSON.stringify({
        items: [
          { id: opaqueId, candidate: 'Anna OS 标志保留 15 秒。', needsReview: false, reason: 'a' },
          { id: opaqueId, candidate: 'Anna OS 标志保留 15 秒。', needsReview: false, reason: 'b' },
        ],
      }),
      stopReason: 'endTurn',
    },
    { rawText: JSON.stringify({ items: [] }), stopReason: 'endTurn' },
    { rawText: JSON.stringify({ items: [{ id: opaqueId, candidate: 'Anna OS 标志保留 15 秒。', needsReview: false, reason: 'a', extra: 1 }] }), stopReason: 'endTurn' },
    { rawText: 'not json at all', stopReason: 'endTurn' },
    { rawText: JSON.stringify({ items: [{ id: opaqueId, candidate: 'Anna OS 标志保留 15 秒。', needsReview: false, reason: 'a' }] }), stopReason: 'maxTokens' },
  ]) {
    const res = validateAiResponse({ ...badCase, guardContext, currentState });
    assert.equal(res.ok, false, `Expected rejection for case: ${badCase.rawText.slice(0, 60)}`);
  }

  // 6. Stale response after user manually edited the cue while AI was in-flight MUST be rejected
  const staleRes = validateAiResponse({
    rawText: JSON.stringify({
      items: [{ id: opaqueId, candidate: 'Anna OS 标志保留 15 秒。', needsReview: false, reason: '缩短' }],
    }),
    stopReason: 'endTurn',
    guardContext,
    currentState: { projectVersion: 11, glossaryVersion: 2, cueVersions: { 'tgt-3': 2 } },
  });
  assert.equal(staleRes.ok, false);
  assert.match(staleRes.error || '', /stale|modified|变更|失效/i);
});
