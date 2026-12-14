/**
 * Built-in isolated editable sample matching .agents/skills/cuecheck-studio/assets/ verbatim.
 * Always isolated from personal user projects so user files are never overwritten.
 */
export const SAMPLE_SOURCE_FILENAME = 'source.en.srt';
export const SAMPLE_TARGET_FILENAME = 'target.zh.vtt';

export const SAMPLE_SOURCE_EN_SRT = `1
00:00:00,000 --> 00:00:01,800
Hold the frame.

2
00:00:01,600 --> 00:00:03,100
Cut to the map.

3
00:00:03,200 --> 00:00:05,200
Keep 15 seconds for the logo.
`;

export const SAMPLE_TARGET_ZH_VTT = `WEBVTT

00:00:00.000 --> 00:00:01.800
定格。

00:00:03.200 --> 00:00:05.200
请为片尾出现的品牌标志预留整整 15 秒的展示时间。
`;

export const SAMPLE_THRESHOLDS = {
  sourceMaxCharsPerLine: 42,
  targetMaxCharsPerLine: 12,
  sourceMaxCps: 25,
  targetMaxCps: 25,
  matchOverlapThreshold: 0.5,
  minShortSliceWarningMs: 300,
};
