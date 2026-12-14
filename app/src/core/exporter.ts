import type {
  BilingualSlice,
  CueRecord,
  ExportResult,
  QaIssue,
  SubtitleFormat,
} from './types.js';
import { formatTimestamp, isValidCueInterval } from './timecode.js';

function findFirstInvalidCue(cues: CueRecord[]): { index: number; cue: CueRecord; reason: string } | null {
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]!;
    if (c.timecodeInvalid) {
      return { index: i + 1, cue: c, reason: c.timecodeError || 'malformed timecode' };
    }
    if (!Number.isFinite(c.startMs) || !Number.isFinite(c.endMs) || c.startMs < 0 || c.endMs < 0) {
      return { index: i + 1, cue: c, reason: 'negative timestamp' };
    }
    if (c.endMs <= c.startMs) {
      return { index: i + 1, cue: c, reason: 'non-positive duration (end <= start)' };
    }
  }
  return null;
}

export function exportSingleTrack(cues: CueRecord[], format: SubtitleFormat): ExportResult {
  const invalid = findFirstInvalidCue(cues);
  if (invalid) {
    return {
      ok: false,
      blockedReason: `Export blocked: ${invalid.cue.track} cue #${invalid.index} has ${invalid.reason}. Fix invalid timing before exporting.`,
      content: '',
      cueCount: 0,
    };
  }

  const ordered = cues
    .map((cue, origIndex) => ({ cue, origIndex }))
    .sort((a, b) => a.cue.startMs - b.cue.startMs || a.cue.endMs - b.cue.endMs || a.origIndex - b.origIndex)
    .map((x) => x.cue);

  const lines: string[] = [];
  if (format === 'vtt') {
    lines.push('WEBVTT', '');
  }

  ordered.forEach((cue, idx) => {
    const start = formatTimestamp(cue.startMs, format);
    const end = formatTimestamp(cue.endMs, format);
    const body = String(cue.text ?? '').replace(/\r\n?/g, '\n');
    if (format === 'srt') {
      lines.push(String(idx + 1));
    }
    lines.push(`${start} --> ${end}`);
    lines.push(body);
    lines.push('');
  });

  const content = lines.join('\n').replace(/\n+$/, '\n');
  return {
    ok: true,
    content: ordered.length === 0 && format === 'vtt' ? 'WEBVTT\n' : ordered.length === 0 ? '' : content,
    cueCount: ordered.length,
  };
}

export function exportBilingualSrt(
  sourceCues: CueRecord[],
  targetCues: CueRecord[],
  order: 'source-top' | 'target-top' = 'source-top',
  minShortSliceWarningMs = 300,
): ExportResult {
  const invSrc = findFirstInvalidCue(sourceCues);
  if (invSrc) {
    return {
      ok: false,
      blockedReason: `Bilingual export blocked: source cue #${invSrc.index} has ${invSrc.reason}. Fix invalid timing first.`,
      content: '',
      cueCount: 0,
    };
  }
  const invTgt = findFirstInvalidCue(targetCues);
  if (invTgt) {
    return {
      ok: false,
      blockedReason: `Bilingual export blocked: target cue #${invTgt.index} has ${invTgt.reason}. Fix invalid timing first.`,
      content: '',
      cueCount: 0,
    };
  }

  const validSrc = sourceCues
    .map((c, idx) => ({ c, idx }))
    .filter((x) => isValidCueInterval(x.c))
    .sort((a, b) => a.c.startMs - b.c.startMs || a.c.endMs - b.c.endMs || a.idx - b.idx)
    .map((x) => x.c);
  const validTgt = targetCues
    .map((c, idx) => ({ c, idx }))
    .filter((x) => isValidCueInterval(x.c))
    .sort((a, b) => a.c.startMs - b.c.startMs || a.c.endMs - b.c.endMs || a.idx - b.idx)
    .map((x) => x.c);

  const pointSet = new Set<number>();
  for (const c of validSrc) {
    pointSet.add(c.startMs);
    pointSet.add(c.endMs);
  }
  for (const c of validTgt) {
    pointSet.add(c.startMs);
    pointSet.add(c.endMs);
  }
  const points = [...pointSet].sort((a, b) => a - b);

  // Sweep active intervals across endpoints
  const rawSlices: BilingualSlice[] = [];
  let sPtr = 0;
  let tPtr = 0;
  const activeSrc: CueRecord[] = [];
  const activeTgt: CueRecord[] = [];

  for (let i = 0; i + 1 < points.length; i++) {
    const segStart = points[i]!;
    const segEnd = points[i + 1]!;
    if (segEnd <= segStart) continue;

    while (sPtr < validSrc.length && validSrc[sPtr]!.startMs <= segStart) {
      activeSrc.push(validSrc[sPtr]!);
      sPtr += 1;
    }
    let sw = 0;
    for (let k = 0; k < activeSrc.length; k++) {
      if (activeSrc[k]!.endMs > segStart) activeSrc[sw++] = activeSrc[k]!;
    }
    activeSrc.length = sw;

    while (tPtr < validTgt.length && validTgt[tPtr]!.startMs <= segStart) {
      activeTgt.push(validTgt[tPtr]!);
      tPtr += 1;
    }
    let tw = 0;
    for (let k = 0; k < activeTgt.length; k++) {
      if (activeTgt[k]!.endMs > segStart) activeTgt[tw++] = activeTgt[k]!;
    }
    activeTgt.length = tw;

    const srcParts = activeSrc
      .map((c) => String(c.text ?? '').replace(/\r\n?/g, '\n'))
      .filter((t) => t.trim().length > 0);
    const tgtParts = activeTgt
      .map((c) => String(c.text ?? '').replace(/\r\n?/g, '\n'))
      .filter((t) => t.trim().length > 0);

    if (srcParts.length === 0 && tgtParts.length === 0) {
      continue;
    }

    const sourceText = srcParts.join('\n');
    const targetText = tgtParts.join('\n');
    const blocks =
      order === 'source-top'
        ? [sourceText, targetText].filter(Boolean)
        : [targetText, sourceText].filter(Boolean);
    const combinedText = blocks.join('\n');

    rawSlices.push({
      startMs: segStart,
      endMs: segEnd,
      sourceIds: activeSrc.map((c) => c.id),
      targetIds: activeTgt.map((c) => c.id),
      sourceText,
      targetText,
      combinedText,
      isShortWarning: segEnd - segStart < minShortSliceWarningMs,
    });
  }

  // Merge ONLY adjacent slices whose active ID sets and combined text are identical
  const merged: BilingualSlice[] = [];
  for (const slice of rawSlices) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.endMs === slice.startMs &&
      prev.combinedText === slice.combinedText &&
      prev.sourceIds.length === slice.sourceIds.length &&
      prev.targetIds.length === slice.targetIds.length &&
      prev.sourceIds.every((id, idx) => id === slice.sourceIds[idx]) &&
      prev.targetIds.every((id, idx) => id === slice.targetIds[idx])
    ) {
      prev.endMs = slice.endMs;
      prev.isShortWarning = prev.endMs - prev.startMs < minShortSliceWarningMs;
    } else {
      merged.push({ ...slice });
    }
  }

  const lines: string[] = [];
  merged.forEach((slice, idx) => {
    lines.push(String(idx + 1));
    lines.push(`${formatTimestamp(slice.startMs, 'srt')} --> ${formatTimestamp(slice.endMs, 'srt')}`);
    lines.push(slice.combinedText);
    lines.push('');
  });

  const shortSliceCount = merged.filter((s) => s.isShortWarning).length;
  return {
    ok: true,
    content: merged.length === 0 ? '' : lines.join('\n').replace(/\n+$/, '\n'),
    cueCount: merged.length,
    rawSliceCount: rawSlices.length,
    mergedSliceCount: merged.length,
    shortSliceCount,
    slices: merged,
  };
}

const FORMULA_LEAD_RE = /^[\t\r\n ]*[=+\-@]/;

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and escapes RFC 4180 CSV fields.
 */
export function escapeCsvField(raw: unknown): string {
  let str = String(raw ?? '');
  if (FORMULA_LEAD_RE.test(str)) {
    str = `'${str}`;
  }
  const needsQuotes = /[",\r\n]/.test(str);
  if (needsQuotes) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportQaCsv(issues: QaIssue[]): string {
  const header = [
    'Track',
    'Line',
    'Start',
    'End',
    'Severity',
    'Issue',
    'Measured',
    'Threshold',
    'Status',
    'Suggestion',
  ];

  const rows = [header.map(escapeCsvField).join(',')];
  for (const issue of issues) {
    const status = issue.ignored ? `ignored (${issue.ignoreReason || 'user'})` : 'open';
    const cells = [
      issue.track,
      String(issue.cueNumber),
      formatTimestamp(issue.startMs, 'vtt'),
      formatTimestamp(issue.endMs, 'vtt'),
      issue.severity,
      issue.message,
      issue.measured,
      issue.threshold,
      status,
      issue.suggestion,
    ];
    rows.push(cells.map(escapeCsvField).join(','));
  }

  return `${rows.join('\r\n')}\r\n`;
}

/**
 * Independent RFC 4180 strict CSV parser for export self-verification and tests.
 */
export function parseCsvStrict(csvText: string): string[][] {
  const text = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
        i += 1;
      } else if (ch === ',') {
        row.push(field);
        field = '';
        i += 1;
      } else if (ch === '\r' || ch === '\n') {
        row.push(field);
        field = '';
        rows.push(row);
        row = [];
        if (ch === '\r' && text[i + 1] === '\n') i += 2;
        else i += 1;
      } else {
        field += ch;
        i += 1;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
