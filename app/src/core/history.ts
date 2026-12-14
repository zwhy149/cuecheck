import type { BatchShiftPreview, CueRecord } from './types.js';
import { intervalOverlapMs, isValidCueInterval } from './timecode.js';
import { nextCueId } from './parser.js';

function countSameTrackOverlaps(cues: CueRecord[]): number {
  const valid = cues.filter(isValidCueInterval).sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const active: CueRecord[] = [];
  let count = 0;
  for (const c of valid) {
    let w = 0;
    for (let i = 0; i < active.length; i++) {
      const prev = active[i]!;
      if (prev.endMs > c.startMs) {
        active[w++] = prev;
        if (intervalOverlapMs(prev.startMs, prev.endMs, c.startMs, c.endMs) > 0) {
          count += 1;
        }
      }
    }
    active.length = w;
    active.push(c);
  }
  return count;
}

export function previewBatchShift(
  cues: CueRecord[],
  targetIds: string[],
  deltaMs: number,
): BatchShiftPreview {
  const idSet = new Set(targetIds);
  const affectedIds: string[] = [];
  const lockedIds: string[] = [];
  const negativeIds: string[] = [];
  const nonPositiveIds: string[] = [];

  for (const c of cues) {
    if (!idSet.has(c.id)) continue;
    affectedIds.push(c.id);
    if (c.locked) lockedIds.push(c.id);
    const ns = c.startMs + deltaMs;
    const ne = c.endMs + deltaMs;
    if (ns < 0 || ne < 0) negativeIds.push(c.id);
    if (ne <= ns) nonPositiveIds.push(c.id);
  }

  const unlockedTargets = cues.filter((c) => idSet.has(c.id) && !c.locked);
  const unlockedNeg = unlockedTargets.filter((c) => c.startMs + deltaMs < 0 || c.endMs + deltaMs < 0);
  const unlockedNonPos = unlockedTargets.filter((c) => c.endMs + deltaMs <= c.startMs + deltaMs);

  const beforeOverlaps = countSameTrackOverlaps(cues);
  const simulatedUnlocked = cues.map((c) =>
    idSet.has(c.id) && !c.locked ? { ...c, startMs: c.startMs + deltaMs, endMs: c.endMs + deltaMs } : c,
  );
  const afterOverlaps = countSameTrackOverlaps(simulatedUnlocked);
  const newOverlapsCount = Math.max(0, afterOverlaps - beforeOverlaps);

  const canApplyAll =
    affectedIds.length > 0 &&
    lockedIds.length === 0 &&
    negativeIds.length === 0 &&
    nonPositiveIds.length === 0;

  const canApplyUnlockedOnly =
    unlockedTargets.length > 0 &&
    unlockedNeg.length === 0 &&
    unlockedNonPos.length === 0;

  let blockReason: string | undefined;
  if (affectedIds.length === 0) {
    blockReason = 'No cues selected for shift.';
  } else if (negativeIds.length > 0) {
    blockReason = `Shift would produce negative timestamps on ${negativeIds.length} cue(s). Atomic shift blocked (never clamped to 0).`;
  } else if (nonPositiveIds.length > 0) {
    blockReason = `Shift would leave ${nonPositiveIds.length} cue(s) with non-positive duration.`;
  } else if (lockedIds.length > 0) {
    blockReason = `${lockedIds.length} cue(s) have locked timecodes. Unlock them or explicitly choose "Shift unlocked only".`;
  }

  return {
    affectedIds,
    lockedIds,
    negativeIds,
    nonPositiveIds,
    newOverlapsCount,
    canApplyAll,
    canApplyUnlockedOnly,
    blockReason,
  };
}

export function applyBatchShift(
  cues: CueRecord[],
  targetIds: string[],
  deltaMs: number,
  options: { unlockedOnly: boolean },
): { ok: boolean; cues: CueRecord[]; shiftedCount: number; error?: string; preview: BatchShiftPreview } {
  const preview = previewBatchShift(cues, targetIds, deltaMs);
  const allowed = options.unlockedOnly ? preview.canApplyUnlockedOnly : preview.canApplyAll;
  if (!allowed) {
    return {
      ok: false,
      cues,
      shiftedCount: 0,
      error: preview.blockReason || 'Batch shift blocked.',
      preview,
    };
  }

  const idSet = new Set(targetIds);
  let shiftedCount = 0;
  const updated = cues.map((c) => {
    if (!idSet.has(c.id)) return c;
    if (c.locked && options.unlockedOnly) return c;
    shiftedCount += 1;
    return {
      ...c,
      startMs: Math.round(c.startMs + deltaMs),
      endMs: Math.round(c.endMs + deltaMs),
      version: c.version + 1,
    };
  });

  return {
    ok: true,
    cues: updated,
    shiftedCount,
    preview,
  };
}

export function splitCueAt(
  cues: CueRecord[],
  cueId: string,
  splitMs?: number,
): { ok: boolean; cues: CueRecord[]; createdId?: string; error?: string } {
  const idx = cues.findIndex((c) => c.id === cueId);
  if (idx === -1) return { ok: false, cues, error: 'Cue not found.' };
  const cue = cues[idx]!;
  if (cue.locked) {
    return { ok: false, cues, error: 'Timecode is locked. Unlock before splitting.' };
  }
  if (!isValidCueInterval(cue) || cue.endMs - cue.startMs < 2) {
    return { ok: false, cues, error: 'Cue duration is too short or invalid to split.' };
  }

  const mid = splitMs !== undefined ? Math.round(splitMs) : Math.round((cue.startMs + cue.endMs) / 2);
  if (mid <= cue.startMs || mid >= cue.endMs) {
    return { ok: false, cues, error: 'Split timestamp must lie strictly inside cue interval.' };
  }

  // Split text intelligently by line break or midpoint
  const rawLines = cue.text.split('\n');
  let textA = cue.text;
  let textB = '';
  if (rawLines.length >= 2) {
    const cut = Math.ceil(rawLines.length / 2);
    textA = rawLines.slice(0, cut).join('\n');
    textB = rawLines.slice(cut).join('\n');
  } else {
    const chars = Array.from(cue.text);
    const half = Math.ceil(chars.length / 2);
    const spaceIdx = cue.text.indexOf(' ', Math.max(0, half - 4));
    if (spaceIdx > 0 && spaceIdx < cue.text.length - 1) {
      textA = cue.text.slice(0, spaceIdx).trim();
      textB = cue.text.slice(spaceIdx + 1).trim();
    } else {
      textA = chars.slice(0, half).join('');
      textB = chars.slice(half).join('');
    }
  }

  const first: CueRecord = {
    ...cue,
    endMs: mid,
    text: textA,
    version: cue.version + 1,
  };
  const createdId = nextCueId(cue.track);
  const second: CueRecord = {
    id: createdId,
    track: cue.track,
    externalId: `${cue.externalId}b`,
    startMs: mid,
    endMs: cue.endMs,
    originalStartMs: mid,
    originalEndMs: cue.endMs,
    originalText: textB,
    text: textB,
    locked: false,
    version: 1,
  };

  const next = [...cues.slice(0, idx), first, second, ...cues.slice(idx + 1)];
  return { ok: true, cues: next, createdId };
}

export function mergeCues(
  cues: CueRecord[],
  firstId: string,
  secondId: string,
): { ok: boolean; cues: CueRecord[]; keptId?: string; error?: string } {
  const idxA = cues.findIndex((c) => c.id === firstId);
  const idxB = cues.findIndex((c) => c.id === secondId);
  if (idxA === -1 || idxB === -1 || idxA === idxB) {
    return { ok: false, cues, error: 'Select two distinct cues on the same track to merge.' };
  }
  const firstIdx = Math.min(idxA, idxB);
  const secondIdx = Math.max(idxA, idxB);
  const a = cues[firstIdx]!;
  const b = cues[secondIdx]!;
  if (a.locked || b.locked) {
    return { ok: false, cues, error: 'Cannot merge cues with locked timecodes.' };
  }
  const mergedText = [a.text.trim(), b.text.trim()].filter(Boolean).join('\n');
  const mergedCue: CueRecord = {
    ...a,
    startMs: Math.min(a.startMs, b.startMs),
    endMs: Math.max(a.endMs, b.endMs),
    text: mergedText,
    timecodeInvalid: undefined,
    timecodeError: undefined,
    version: a.version + 1,
  };

  const next = cues.filter((_, idx) => idx !== secondIdx).map((c, idx) => (idx === firstIdx ? mergedCue : c));
  return { ok: true, cues: next, keptId: mergedCue.id };
}

export function revertCueToOriginal(cues: CueRecord[], cueId: string): CueRecord[] {
  return cues.map((c) => {
    if (c.id !== cueId) return c;
    return {
      ...c,
      text: c.originalText,
      startMs: c.locked ? c.startMs : c.originalStartMs,
      endMs: c.locked ? c.endMs : c.originalEndMs,
      timecodeInvalid: undefined,
      timecodeError: undefined,
      version: c.version + 1,
    };
  });
}

export interface HistoryManager<T> {
  current(): T;
  push(nextState: T, label: string): void;
  undo(): T;
  redo(): T;
  canUndo(): boolean;
  canRedo(): boolean;
  lastActionLabel(): string;
  reset(state: T): void;
}

function cloneDeep<T>(value: T): T {
  return structuredClone(value);
}

export function createHistoryManager<T>(initial: T, maxDepth = 100): HistoryManager<T> {
  let past: Array<{ state: T; label: string }> = [];
  let present: T = cloneDeep(initial);
  let future: Array<{ state: T; label: string }> = [];
  let currentLabel = 'init';

  return {
    current: () => cloneDeep(present),
    push(nextState: T, label: string) {
      past.push({ state: cloneDeep(present), label: currentLabel });
      if (past.length > maxDepth) past = past.slice(past.length - maxDepth);
      present = cloneDeep(nextState);
      currentLabel = label;
      future = [];
    },
    undo(): T {
      const prev = past.pop();
      if (!prev) return cloneDeep(present);
      future.push({ state: cloneDeep(present), label: currentLabel });
      present = cloneDeep(prev.state);
      currentLabel = prev.label;
      return cloneDeep(present);
    },
    redo(): T {
      const next = future.pop();
      if (!next) return cloneDeep(present);
      past.push({ state: cloneDeep(present), label: currentLabel });
      present = cloneDeep(next.state);
      currentLabel = next.label;
      return cloneDeep(present);
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    lastActionLabel: () => currentLabel,
    reset(state: T) {
      past = [];
      future = [];
      present = cloneDeep(state);
      currentLabel = 'reset';
    },
  };
}
