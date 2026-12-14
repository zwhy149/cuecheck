const segmenter: Intl.Segmenter | null =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('und', { granularity: 'grapheme' })
    : null;

const WHITESPACE_ONLY_RE = /^\s+$/;

/**
 * Counts visible grapheme clusters.
 * - Punctuation is counted.
 * - Whitespace and line breaks are excluded.
 * - Compound emojis and combining diacritics stay intact as 1 grapheme.
 */
export function countGraphemes(text: string): number {
  if (!text) return 0;
  if (segmenter) {
    let count = 0;
    for (const seg of segmenter.segment(text)) {
      if (!WHITESPACE_ONLY_RE.test(seg.segment)) {
        count += 1;
      }
    }
    return count;
  }
  // Fallback if Intl.Segmenter is unavailable
  const stripped = text.replace(/\s+/g, '');
  return Array.from(stripped).length;
}

export interface CueTextMetrics {
  lineCounts: number[];
  maxLineChars: number;
  longestLineIndex: number;
  totalGraphemes: number;
  cps: number | null;
  isBlank: boolean;
}

export function computeLineMetrics(text: string, durationMs: number): CueTextMetrics {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const lineCounts = lines.map((line) => countGraphemes(line));
  let maxLineChars = 0;
  let longestLineIndex = 0;
  let totalGraphemes = 0;
  for (let i = 0; i < lineCounts.length; i++) {
    const c = lineCounts[i]!;
    totalGraphemes += c;
    if (c > maxLineChars) {
      maxLineChars = c;
      longestLineIndex = i;
    }
  }
  const cps = Number.isFinite(durationMs) && durationMs > 0 ? (totalGraphemes * 1000) / durationMs : null;
  return {
    lineCounts,
    maxLineChars,
    longestLineIndex,
    totalGraphemes,
    cps,
    isBlank: totalGraphemes === 0,
  };
}
