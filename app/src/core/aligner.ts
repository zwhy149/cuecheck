import type {
  AlignmentCandidate,
  AlignmentLink,
  AlignmentResult,
  CueRecord,
  ManualOverrideState,
} from './types.js';
import { intervalOverlapMs, isValidCueInterval } from './timecode.js';

function pairKey(sourceId: string, targetId: string): string {
  return `${sourceId}::${targetId}`;
}

/**
 * Sweep-line deterministic timeline aligner: O((N + M) log(N + M) + K) where K is overlapping pairs.
 * Never performs O(N * M) Cartesian product so 5,000+ cues run in milliseconds.
 */
export function alignTracks(
  sourceCues: CueRecord[],
  targetCues: CueRecord[],
  overrides: ManualOverrideState,
  matchThreshold = 0.5,
): AlignmentResult {
  const validSources = sourceCues.filter(isValidCueInterval);
  const validTargets = targetCues.filter(isValidCueInterval);

  const sourceById = new Map(sourceCues.map((c) => [c.id, c]));
  const targetById = new Map(targetCues.map((c) => [c.id, c]));

  const sortedSources = [...validSources].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const sortedTargets = [...validTargets].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const excludedSet = new Set(overrides.excludedPairs.map((p) => pairKey(p.sourceId, p.targetId)));
  const candidatesBySource: Record<string, AlignmentCandidate[]> = {};
  const candidatesByTarget: Record<string, AlignmentCandidate[]> = {};

  for (const s of sourceCues) candidatesBySource[s.id] = [];
  for (const t of targetCues) candidatesByTarget[t.id] = [];

  // Two-pointer sweep with active target window to handle nested/long cues safely
  const activeTargets: CueRecord[] = [];
  let tIdx = 0;

  for (const s of sortedSources) {
    // Advance tIdx: add all targets starting before s.endMs
    while (tIdx < sortedTargets.length && sortedTargets[tIdx]!.startMs < s.endMs) {
      activeTargets.push(sortedTargets[tIdx]!);
      tIdx += 1;
    }
    // Prune targets that ended at or before s.startMs (since sortedSources has monotonic startMs)
    let writePtr = 0;
    for (let i = 0; i < activeTargets.length; i++) {
      const t = activeTargets[i]!;
      if (t.endMs > s.startMs) {
        activeTargets[writePtr++] = t;
      }
    }
    activeTargets.length = writePtr;

    const durS = s.endMs - s.startMs;
    for (const t of activeTargets) {
      const overlap = intervalOverlapMs(s.startMs, s.endMs, t.startMs, t.endMs);
      if (overlap <= 0) continue;
      const durT = t.endMs - t.startMs;
      const minDur = Math.min(durS, durT);
      if (minDur <= 0) continue;
      const score = overlap / minDur;
      const cand: AlignmentCandidate = {
        sourceId: s.id,
        targetId: t.id,
        overlapMs: overlap,
        score,
        startDeltaMs: t.startMs - s.startMs,
      };
      candidatesBySource[s.id]!.push(cand);
      candidatesByTarget[t.id]!.push(cand);
    }
  }

  for (const list of Object.values(candidatesBySource)) {
    list.sort((a, b) => b.score - a.score || Math.abs(a.startDeltaMs) - Math.abs(b.startDeltaMs));
  }
  for (const list of Object.values(candidatesByTarget)) {
    list.sort((a, b) => b.score - a.score || Math.abs(a.startDeltaMs) - Math.abs(b.startDeltaMs));
  }

  const links: AlignmentLink[] = [];
  const linkedPairKeys = new Set<string>();
  const manualSourceIds = new Set<string>();
  const manualTargetIds = new Set<string>();

  // 1. Apply manual bindings first (strictly take precedence over automatic alignment)
  for (const m of overrides.manualLinks) {
    const s = sourceById.get(m.sourceId);
    const t = targetById.get(m.targetId);
    if (!s || !t) continue;
    const key = pairKey(s.id, t.id);
    if (linkedPairKeys.has(key)) continue;
    const overlap = isValidCueInterval(s) && isValidCueInterval(t) ? intervalOverlapMs(s.startMs, s.endMs, t.startMs, t.endMs) : 0;
    const minDur = isValidCueInterval(s) && isValidCueInterval(t) ? Math.min(s.endMs - s.startMs, t.endMs - t.startMs) : 0;
    const score = minDur > 0 ? overlap / minDur : 0;
    links.push({
      sourceId: s.id,
      targetId: t.id,
      mode: 'manual',
      score,
      overlapMs: overlap,
    });
    linkedPairKeys.add(key);
    manualSourceIds.add(s.id);
    manualTargetIds.add(t.id);
  }

  // 2. Compute eligible automatic candidates (>= threshold, positive overlap, not excluded, not manually bound)
  const eligibleBySource = new Map<string, AlignmentCandidate[]>();
  const eligibleByTarget = new Map<string, AlignmentCandidate[]>();

  for (const s of sortedSources) {
    if (manualSourceIds.has(s.id)) continue;
    const cands = (candidatesBySource[s.id] ?? []).filter(
      (c) => c.overlapMs > 0 && c.score >= matchThreshold && !excludedSet.has(pairKey(c.sourceId, c.targetId)) && !manualTargetIds.has(c.targetId),
    );
    if (cands.length > 0) {
      eligibleBySource.set(s.id, cands);
      for (const c of cands) {
        let tList = eligibleByTarget.get(c.targetId);
        if (!tList) {
          tList = [];
          eligibleByTarget.set(c.targetId, tList);
        }
        tList.push(c);
      }
    }
  }

  const ambiguousSourceIds: string[] = [];
  const ambiguousTargetIds: string[] = [];
  const autoLinkedSources = new Set<string>();
  const autoLinkedTargets = new Set<string>();

  for (const [sId, sCands] of eligibleBySource.entries()) {
    if (sCands.length > 1) {
      ambiguousSourceIds.push(sId);
      continue;
    }
    const only = sCands[0]!;
    const tCands = eligibleByTarget.get(only.targetId) ?? [];
    if (tCands.length === 1 && tCands[0]!.sourceId === sId) {
      // Unique bidirectional candidate -> auto aligned
      links.push({
        sourceId: sId,
        targetId: only.targetId,
        mode: 'auto',
        score: only.score,
        overlapMs: only.overlapMs,
      });
      linkedPairKeys.add(pairKey(sId, only.targetId));
      autoLinkedSources.add(sId);
      autoLinkedTargets.add(only.targetId);
    }
  }

  for (const [tId, tCands] of eligibleByTarget.entries()) {
    if (tCands.length > 1) {
      ambiguousTargetIds.push(tId);
    }
  }

  const pairedSourceSet = new Set<string>([...manualSourceIds, ...autoLinkedSources, ...ambiguousSourceIds]);
  const pairedTargetSet = new Set<string>([...manualTargetIds, ...autoLinkedTargets, ...ambiguousTargetIds]);

  const unpairedSourceIds = sourceCues
    .filter((s) => isValidCueInterval(s) && !pairedSourceSet.has(s.id))
    .map((s) => s.id);

  const unpairedTargetIds = targetCues
    .filter((t) => isValidCueInterval(t) && !pairedTargetSet.has(t.id))
    .map((t) => t.id);

  return {
    links,
    candidatesBySource,
    candidatesByTarget,
    ambiguousSourceIds,
    ambiguousTargetIds,
    unpairedSourceIds,
    unpairedTargetIds,
  };
}
