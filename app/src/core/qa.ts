import type {
  AlignmentResult,
  CueRecord,
  GlossaryEntry,
  IgnoredIssueRule,
  QaIssue,
  QaThresholds,
  TrackId,
} from './types.js';
import { computeLineMetrics } from './grapheme.js';
import { intervalOverlapMs, isValidCueInterval } from './timecode.js';

export const DEFAULT_THRESHOLDS: QaThresholds = {
  sourceMaxCharsPerLine: 42,
  targetMaxCharsPerLine: 16,
  sourceMaxCps: 25,
  targetMaxCps: 25,
  matchOverlapThreshold: 0.5,
  minShortSliceWarningMs: 300,
};

interface NumberToken {
  sign: string;
  value: string;
  unitKind: string | null;
  raw: string;
}

const UNIT_GROUPS: Array<{ kind: string; pattern: RegExp }> = [
  { kind: 'second', pattern: /^(?:seconds?|secs?|s|秒钟?|秒)$/i },
  { kind: 'minute', pattern: /^(?:minutes?|mins?|min|分钟|分)$/i },
  { kind: 'hour', pattern: /^(?:hours?|hrs?|hr|h|小时|钟头)$/i },
  { kind: 'day', pattern: /^(?:days?|天|日)$/i },
  { kind: 'week', pattern: /^(?:weeks?|周|星期)$/i },
  { kind: 'month', pattern: /^(?:months?|个月|月)$/i },
  { kind: 'year', pattern: /^(?:years?|yrs?|年)$/i },
  { kind: 'percent', pattern: /^(?:%|percent|百分比|百分之)$/i },
  { kind: 'currency_usd', pattern: /^(?:\$|usd|dollars?|美元|美金)$/i },
  { kind: 'currency_cny', pattern: /^(?:¥|￥|rmb|cny|yuan|元|人民币)$/i },
  { kind: 'currency_eur', pattern: /^(?:€|eur|euros?|欧元)$/i },
  { kind: 'meter', pattern: /^(?:meters?|metres?|m|米)$/i },
  { kind: 'kilometer', pattern: /^(?:kilometers?|kilometres?|km|公里|千米)$/i },
  { kind: 'kilogram', pattern: /^(?:kilograms?|kg|公斤|千克)$/i },
  { kind: 'millisecond', pattern: /^(?:milliseconds?|ms|毫秒)$/i },
  { kind: 'byte_gb', pattern: /^(?:gb|gigabytes?)$/i },
  { kind: 'byte_mb', pattern: /^(?:mb|megabytes?)$/i },
];

function classifyUnit(rawUnit: string | undefined): string | null {
  if (!rawUnit) return null;
  const trimmed = rawUnit.trim();
  for (const g of UNIT_GROUPS) {
    if (g.pattern.test(trimmed)) return g.kind;
  }
  return null;
}

const NUMBER_WITH_UNIT_RE =
  /([+-])?\s*([$¥￥€])?\s*(\d+(?:[.,]\d+)?)\s*(%|milliseconds?|ms|seconds?|secs?|s(?![A-Za-z])|minutes?|mins?|min(?![A-Za-z])|hours?|hrs?|hr(?![A-Za-z])|h(?![A-Za-z])|days?|weeks?|months?|years?|yrs?|kilometers?|km|meters?|metres?|m(?![A-Za-z])|kilograms?|kg|gb|mb|usd|rmb|cny|eur|dollars?|euros?|毫秒|秒钟|秒|分钟|分|小时|天|日|周|个月|年|美元|美金|人民币|欧元|元|公里|千米|米|公斤|千克)?/gi;

export function extractNumberTokens(text: string): NumberToken[] {
  const out: NumberToken[] = [];
  NUMBER_WITH_UNIT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NUMBER_WITH_UNIT_RE.exec(text)) !== null) {
    const sign = m[1] === '-' ? '-' : m[1] === '+' ? '+' : '';
    const prefixCurrency = m[2];
    const numStr = m[3]!.replace(/,/g, '');
    const suffixUnit = m[4];
    const unitKind = classifyUnit(suffixUnit) ?? classifyUnit(prefixCurrency);
    out.push({
      sign,
      value: String(Number(numStr)),
      unitKind,
      raw: m[0].trim(),
    });
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textContainsTerm(text: string, term: string, caseSensitive: boolean): boolean {
  if (!term.trim()) return false;
  const flags = caseSensitive ? '' : 'i';
  const asciiWord = /^[A-Za-z0-9]/.test(term) && /[A-Za-z0-9]$/.test(term);
  const pattern = asciiWord
    ? `(?:^|[^A-Za-z0-9_])${escapeRegExp(term)}(?=$|[^A-Za-z0-9_])`
    : escapeRegExp(term);
  return new RegExp(pattern, flags).test(text);
}

export interface QaCheckInput {
  sourceCues: CueRecord[];
  targetCues: CueRecord[];
  alignment: AlignmentResult;
  thresholds: QaThresholds;
  glossary: GlossaryEntry[];
  ignoredIssues: IgnoredIssueRule[];
}

export function runQaChecks(input: QaCheckInput): QaIssue[] {
  const { sourceCues, targetCues, alignment, thresholds, glossary, ignoredIssues } = input;
  const ignoreMap = new Map(ignoredIssues.map((r) => [r.signature, r]));
  const issues: QaIssue[] = [];
  let seq = 0;

  const pushIssue = (draft: Omit<QaIssue, 'id' | 'ignored' | 'ignoreReason'>) => {
    seq += 1;
    const rule = ignoreMap.get(draft.signature);
    issues.push({
      ...draft,
      id: `qa_${seq}_${draft.signature}`,
      ignored: Boolean(rule),
      ignoreReason: rule?.reason,
    });
  };

  const inspectTrack = (cues: CueRecord[], track: TrackId) => {
    const maxChars = track === 'source' ? thresholds.sourceMaxCharsPerLine : thresholds.targetMaxCharsPerLine;
    const maxCps = track === 'source' ? thresholds.sourceMaxCps : thresholds.targetMaxCps;
    const cueIndexMap = new Map<string, number>();

    cues.forEach((cue, idx) => {
      const cueNumber = idx + 1;
      cueIndexMap.set(cue.id, cueNumber);

      if (cue.timecodeInvalid) {
        pushIssue({
          signature: `malformed_timecode:${cue.id}`,
          track,
          cueId: cue.id,
          cueNumber,
          startMs: cue.startMs,
          endMs: cue.endMs,
          severity: 'error',
          type: 'malformed_timecode',
          message: cue.timecodeError || 'Malformed timecode format.',
          measured: cue.rawTimecode || 'invalid',
          threshold: 'valid HH:MM:SS',
          suggestion: 'Repair the start and end timecodes to valid SRT/VTT format.',
        });
      } else {
        if (cue.startMs < 0 || cue.endMs < 0) {
          pushIssue({
            signature: `negative_time:${cue.id}`,
            track,
            cueId: cue.id,
            cueNumber,
            startMs: cue.startMs,
            endMs: cue.endMs,
            severity: 'error',
            type: 'negative_time',
            message: 'Negative timestamp is not allowed.',
            measured: `${cue.startMs}ms -> ${cue.endMs}ms`,
            threshold: '>= 0ms',
            suggestion: 'Adjust start/end time to non-negative milliseconds.',
          });
        }
        if (cue.endMs <= cue.startMs) {
          pushIssue({
            signature: `non_positive_duration:${cue.id}`,
            track,
            cueId: cue.id,
            cueNumber,
            startMs: cue.startMs,
            endMs: cue.endMs,
            severity: 'error',
            type: 'non_positive_duration',
            message: 'End time must be strictly greater than start time.',
            measured: `${cue.endMs - cue.startMs}ms`,
            threshold: '> 0ms',
            suggestion: 'Increase end time or adjust start time for positive duration.',
          });
        }
      }

      const dur = isValidCueInterval(cue) ? cue.endMs - cue.startMs : 0;
      const metrics = computeLineMetrics(cue.text, dur);

      if (metrics.isBlank) {
        pushIssue({
          signature: `blank_text:${cue.id}`,
          track,
          cueId: cue.id,
          cueNumber,
          startMs: cue.startMs,
          endMs: cue.endMs,
          severity: 'warning',
          type: 'blank_text',
          message: 'Subtitle cue text is blank.',
          measured: '0 chars',
          threshold: '>= 1 char',
          suggestion: 'Enter subtitle text or remove the empty cue.',
        });
      }

      // Single-line length check: strictly > threshold using unrounded count
      if (metrics.maxLineChars > maxChars) {
        pushIssue({
          signature: `line_too_long:${cue.id}`,
          track,
          cueId: cue.id,
          cueNumber,
          startMs: cue.startMs,
          endMs: cue.endMs,
          severity: 'warning',
          type: 'line_too_long',
          message: `Line ${metrics.longestLineIndex + 1} exceeds single-line limit (${metrics.maxLineChars} > ${maxChars} chars).`,
          measured: `${metrics.maxLineChars} chars`,
          threshold: `<= ${maxChars} chars`,
          suggestion: 'Shorten wording or split into two balanced lines.',
        });
      }

      // CPS check: strictly > threshold using unrounded value
      if (metrics.cps !== null && metrics.cps > maxCps) {
        pushIssue({
          signature: `cps_too_fast:${cue.id}`,
          track,
          cueId: cue.id,
          cueNumber,
          startMs: cue.startMs,
          endMs: cue.endMs,
          severity: 'warning',
          type: 'cps_too_fast',
          message: `Reading speed too fast (${metrics.cps.toFixed(1)} > ${maxCps} CPS).`,
          measured: `${metrics.cps.toFixed(1)} CPS`,
          threshold: `<= ${maxCps} CPS`,
          suggestion: 'Trim text or extend cue duration if room allows.',
        });
      }
    });

    // Same-track overlap sweep (handles nested intervals, never only adjacent rows!)
    const validSorted = cues
      .filter(isValidCueInterval)
      .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

    const active: CueRecord[] = [];
    for (const curr of validSorted) {
      let writeIdx = 0;
      for (let i = 0; i < active.length; i++) {
        const prev = active[i]!;
        if (prev.endMs > curr.startMs) {
          active[writeIdx++] = prev;
          const overlap = intervalOverlapMs(prev.startMs, prev.endMs, curr.startMs, curr.endMs);
          if (overlap > 0) {
            const prevNum = cueIndexMap.get(prev.id) ?? 0;
            const currNum = cueIndexMap.get(curr.id) ?? 0;
            pushIssue({
              signature: `same_track_overlap:${track}:${prev.id}:${curr.id}`,
              track,
              cueId: prev.id,
              relatedCueId: curr.id,
              cueNumber: prevNum,
              startMs: curr.startMs,
              endMs: Math.min(prev.endMs, curr.endMs),
              severity: 'warning',
              type: 'same_track_overlap',
              message: `Same-track overlap of ${overlap} ms between #${prevNum} and #${currNum}.`,
              measured: `${overlap} ms`,
              threshold: '0 ms',
              suggestion: `Adjust #${prevNum} end time or #${currNum} start time (or ignore if dual speakers).`,
              overlapMs: overlap,
            });
          }
        }
      }
      active.length = writeIdx;
      active.push(curr);
    }
  };

  inspectTrack(sourceCues, 'source');
  inspectTrack(targetCues, 'target');

  const sourceIndexMap = new Map(sourceCues.map((c, idx) => [c.id, idx + 1]));
  const targetIndexMap = new Map(targetCues.map((c, idx) => [c.id, idx + 1]));
  const sourceById = new Map(sourceCues.map((c) => [c.id, c]));
  const targetById = new Map(targetCues.map((c) => [c.id, c]));

  // Unpaired source cues ("possible missing translation")
  for (const sId of alignment.unpairedSourceIds) {
    const cue = sourceById.get(sId);
    if (!cue) continue;
    const num = sourceIndexMap.get(sId) ?? 0;
    pushIssue({
      signature: `unpaired_source:${sId}`,
      track: 'source',
      cueId: sId,
      cueNumber: num,
      startMs: cue.startMs,
      endMs: cue.endMs,
      severity: 'warning',
      type: 'unpaired_source',
      message: `Source #${num} has no matched target cue (possible missing translation).`,
      measured: '0 matches',
      threshold: `>= ${(thresholds.matchOverlapThreshold * 100).toFixed(0)}% overlap`,
      suggestion: 'Add a translation at this time range or manually bind an existing target cue.',
    });
  }

  // Unpaired target cues ("target awaiting pairing")
  for (const tId of alignment.unpairedTargetIds) {
    const cue = targetById.get(tId);
    if (!cue) continue;
    const num = targetIndexMap.get(tId) ?? 0;
    pushIssue({
      signature: `unpaired_target:${tId}`,
      track: 'target',
      cueId: tId,
      cueNumber: num,
      startMs: cue.startMs,
      endMs: cue.endMs,
      severity: 'info',
      type: 'unpaired_target',
      message: `Target #${num} has no matched source cue (awaiting pairing).`,
      measured: '0 matches',
      threshold: `>= ${(thresholds.matchOverlapThreshold * 100).toFixed(0)}% overlap`,
      suggestion: 'Check timing alignment or manually bind to a source cue.',
    });
  }

  // Paired checks: glossary consistency + number/unit changes
  for (const link of alignment.links) {
    const s = sourceById.get(link.sourceId);
    const t = targetById.get(link.targetId);
    if (!s || !t) continue;
    const sNum = sourceIndexMap.get(s.id) ?? 0;
    const tNum = targetIndexMap.get(t.id) ?? 0;

    // 1. Glossary enforcement
    for (const entry of glossary) {
      const sourceVariants = [entry.sourceTerm, ...entry.aliases].filter(Boolean);
      const hitSource = sourceVariants.some((v) => textContainsTerm(s.text, v, entry.caseSensitive));
      if (hitSource && !textContainsTerm(t.text, entry.targetTerm, entry.caseSensitive)) {
        pushIssue({
          signature: `glossary_mismatch:${s.id}:${t.id}:${entry.id}`,
          track: 'pair',
          cueId: t.id,
          relatedCueId: s.id,
          cueNumber: tNum,
          startMs: t.startMs,
          endMs: t.endMs,
          severity: 'warning',
          type: 'glossary_mismatch',
          message: `Glossary mismatch on pair S#${sNum}/T#${tNum}: "${entry.sourceTerm}" should use "${entry.targetTerm}".`,
          measured: `missing "${entry.targetTerm}"`,
          threshold: `${entry.sourceTerm} -> ${entry.targetTerm}`,
          suggestion: `Update target cue #${tNum} to include "${entry.targetTerm}" or ignore if intentional.`,
        });
      }
    }

    // 2. Number & unit discrepancy reminder
    const srcNums = extractNumberTokens(s.text);
    const tgtNums = extractNumberTokens(t.text);
    if (srcNums.length > 0 || tgtNums.length > 0) {
      const srcSig = srcNums.map((n) => `${n.sign}${n.value}${n.unitKind ? `:${n.unitKind}` : ''}`).sort();
      const tgtSig = tgtNums.map((n) => `${n.sign}${n.value}${n.unitKind ? `:${n.unitKind}` : ''}`).sort();
      const same = srcSig.length === tgtSig.length && srcSig.every((val, i) => val === tgtSig[i]);
      if (!same) {
        pushIssue({
          signature: `number_unit_mismatch:${s.id}:${t.id}`,
          track: 'pair',
          cueId: t.id,
          relatedCueId: s.id,
          cueNumber: tNum,
          startMs: t.startMs,
          endMs: t.endMs,
          severity: 'warning',
          type: 'number_unit_mismatch',
          message: `Number or unit changed between S#${sNum} (${srcNums.map((n) => n.raw).join(', ') || 'none'}) and T#${tNum} (${tgtNums.map((n) => n.raw).join(', ') || 'none'}).`,
          measured: tgtNums.map((n) => n.raw).join(', ') || 'none',
          threshold: srcNums.map((n) => n.raw).join(', ') || 'none',
          suggestion: 'Verify whether numeric value, sign, or unit was translated accurately.',
        });
      }
    }
  }

  // Sort deterministically: active errors first, then startMs
  const sevRank: Record<string, number> = { error: 0, warning: 1, info: 2 };
  issues.sort(
    (a, b) =>
      Number(a.ignored) - Number(b.ignored) ||
      (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9) ||
      a.startMs - b.startMs ||
      a.cueNumber - b.cueNumber,
  );

  return issues;
}
