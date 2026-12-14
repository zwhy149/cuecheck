import {
  exportBilingualSrt,
  exportQaCsv,
  exportSingleTrack,
  formatTimestamp,
  parseCsvStrict,
  parseSubtitleText,
  serializeProjectJson,
} from '../core/index.js';
import { t } from '../i18n/messages.js';
import { h, triggerBlobDownload } from './dom-helpers.js';
import type { CueCheckStore } from './state.js';

function closeOnBackdrop(store: CueCheckStore, ev: Event): void {
  if (ev.target === ev.currentTarget) {
    store.ui.modal = null;
    store.notify('info', store.ui.uiLanguage === 'zh-CN' ? '已关闭弹窗。' : 'Closed dialog.');
  }
}

export function renderActiveModal(store: CueCheckStore): HTMLElement | null {
  const kind = store.ui.modal;
  if (!kind) return null;

  if (kind === 'export') return renderExportModal(store);
  if (kind === 'batch_shift') return renderBatchShiftModal(store);
  if (kind === 'metadata_warning') return renderMetadataModal(store);
  if (kind === 'bind_dialog') return renderBindModal(store);
  if (kind === 'ai_preview' || kind === 'ai_high_cost') return renderAiConfirmModal(store, kind === 'ai_high_cost');
  return null;
}

function renderExportModal(store: CueCheckStore): HTMLElement {
  const lang = store.ui.uiLanguage;
  const srcRes = exportSingleTrack(store.data.sourceCues, store.data.sourceFormat);
  const tgtRes = exportSingleTrack(store.data.targetCues, store.data.targetFormat);
  const biRes = exportBilingualSrt(
    store.data.sourceCues,
    store.data.targetCues,
    store.ui.bilingualExportOrder,
    store.data.thresholds.minShortSliceWarningMs,
  );
  const csvContent = exportQaCsv(store.issues);

  // Self-verify exports by re-parsing before allowing download
  const verifyDownload = (filename: string, content: string, verifyFn: () => string, mime: string) => {
    try {
      const checkMsg = verifyFn();
      triggerBlobDownload(filename, content, mime);
      store.notify('success', `${filename} downloaded (${checkMsg}).`);
    } catch (err) {
      store.notify('error', `Export verification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const srcBase = (store.data.sourceFileName || 'source').replace(/\.(srt|vtt)$/i, '');
  const tgtBase = (store.data.targetFileName || 'target').replace(/\.(srt|vtt)$/i, '');

  return h(
    'div',
    { className: 'cc-modal-backdrop', dataset: { testid: 'export-modal' }, onClick: (e: Event) => closeOnBackdrop(store, e) },
    h(
      'div',
      { className: 'cc-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t(lang, 'exportModalTitle') },
      h(
        'div',
        { className: 'cc-modal-head' },
        h('h3', null, t(lang, 'exportModalTitle')),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => {
              store.ui.modal = null;
              store.clearToast();
            },
          },
          t(lang, 'close'),
        ),
      ),
      h(
        'div',
        { className: 'cc-modal-body' },
        h(
          'div',
          { className: 'cc-badge ok' },
          lang === 'zh-CN'
            ? '所有导出均为本地免费副本（0 Energy），不会覆盖原轨道或原文件，并在下载前自动回读校验。'
            : 'All exports run locally at 0 Energy as clean copies without mutating your tracks, with round-trip verification.',
        ),
        h(
          'div',
          { className: 'cc-export-grid' },
          // Source export
          h(
            'div',
            { className: 'cc-export-box' },
            h('strong', null, `${t(lang, 'sourceTrack')} (.${store.data.sourceFormat})`),
            srcRes.ok
              ? h('span', { className: 'cc-issue-meta' }, `${srcRes.cueCount} cues ready`)
              : h('span', { className: 'cc-badge error' }, srcRes.blockedReason || 'Blocked'),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-primary',
                dataset: { testid: 'download-source-btn' },
                disabled: !srcRes.ok || store.data.sourceCues.length === 0,
                onClick: () =>
                  verifyDownload(
                    `${srcBase}.fixed.${store.data.sourceFormat}`,
                    srcRes.content,
                    () => {
                      const re = parseSubtitleText(srcRes.content, `check.${store.data.sourceFormat}`, 'source', store.data.sourceFormat);
                      if (re.parseErrors.length > 0 || re.cues.length !== srcRes.cueCount) {
                        throw new Error(`Re-parse mismatch (${re.cues.length}/${srcRes.cueCount})`);
                      }
                      return `verified ${re.cues.length} cues`;
                    },
                    'text/plain;charset=utf-8',
                  ),
              },
              `${t(lang, 'exportSourceBtn')} (.${store.data.sourceFormat})`,
            ),
          ),
          // Target export
          h(
            'div',
            { className: 'cc-export-box' },
            h('strong', null, `${t(lang, 'targetTrack')} (.${store.data.targetFormat})`),
            tgtRes.ok
              ? h('span', { className: 'cc-issue-meta' }, `${tgtRes.cueCount} cues ready`)
              : h('span', { className: 'cc-badge error' }, tgtRes.blockedReason || 'Blocked'),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-primary',
                dataset: { testid: 'download-target-btn' },
                disabled: !tgtRes.ok || store.data.targetCues.length === 0,
                onClick: () =>
                  verifyDownload(
                    `${tgtBase}.fixed.${store.data.targetFormat}`,
                    tgtRes.content,
                    () => {
                      const re = parseSubtitleText(tgtRes.content, `check.${store.data.targetFormat}`, 'target', store.data.targetFormat);
                      if (re.parseErrors.length > 0 || re.cues.length !== tgtRes.cueCount) {
                        throw new Error(`Re-parse mismatch (${re.cues.length}/${tgtRes.cueCount})`);
                      }
                      return `verified ${re.cues.length} cues`;
                    },
                    'text/plain;charset=utf-8',
                  ),
              },
              `${t(lang, 'exportTargetBtn')} (.${store.data.targetFormat})`,
            ),
          ),
          // Bilingual SRT export
          h(
            'div',
            { className: 'cc-export-box' },
            h('strong', null, `${t(lang, 'exportBilingualBtn')} (.srt)`),
            h(
              'label',
              { className: 'cc-issue-meta', style: 'display:flex;align-items:center;gap:6px;' },
              t(lang, 'bilingualOrderLabel'),
              h(
                'select',
                {
                  className: 'cc-select',
                  value: store.ui.bilingualExportOrder,
                  onChange: (e: Event) => {
                    store.ui.bilingualExportOrder = (e.target as HTMLSelectElement).value as 'source-top' | 'target-top';
                    store.notify('info', 'Updated bilingual line order preview.');
                  },
                },
                h('option', { value: 'source-top' }, t(lang, 'sourceTop')),
                h('option', { value: 'target-top' }, t(lang, 'targetTop')),
              ),
            ),
            biRes.ok
              ? h(
                  'span',
                  { className: 'cc-issue-meta' },
                  `Raw slices: ${biRes.rawSliceCount ?? 0} → Final: ${biRes.mergedSliceCount ?? 0}` +
                    ((biRes.shortSliceCount ?? 0) > 0 ? ` · ${biRes.shortSliceCount} short slice warning(s)` : ''),
                )
              : h('span', { className: 'cc-badge error' }, biRes.blockedReason || 'Blocked'),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-primary',
                dataset: { testid: 'download-bilingual-btn' },
                disabled: !biRes.ok || (store.data.sourceCues.length === 0 && store.data.targetCues.length === 0),
                onClick: () =>
                  verifyDownload(
                    `${srcBase}.bilingual.srt`,
                    biRes.content,
                    () => {
                      const re = parseSubtitleText(biRes.content, 'check.srt', 'source', 'srt');
                      if (re.parseErrors.length > 0 || re.cues.length !== biRes.cueCount) {
                        throw new Error(`Re-parse mismatch (${re.cues.length}/${biRes.cueCount})`);
                      }
                      return `verified ${re.cues.length} bilingual cues`;
                    },
                    'text/plain;charset=utf-8',
                  ),
              },
              t(lang, 'exportBilingualBtn'),
            ),
          ),
          // Always-available QA CSV + Project JSON
          h(
            'div',
            { className: 'cc-export-box' },
            h('strong', null, 'QA CSV & Project JSON'),
            h(
              'span',
              { className: 'cc-issue-meta' },
              `${store.issues.length} QA rows · Formula-injection safe · Always available`,
            ),
            h(
              'div',
              { style: 'display:flex;gap:6px;flex-wrap:wrap;' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn',
                  dataset: { testid: 'download-csv-btn' },
                  onClick: () =>
                    verifyDownload(
                      `${srcBase}.qa-report.csv`,
                      csvContent,
                      () => {
                        const rows = parseCsvStrict(csvContent);
                        if (rows.length !== store.issues.length + 1) {
                          throw new Error(`CSV row count mismatch (${rows.length})`);
                        }
                        return `verified ${rows.length - 1} CSV issue row(s)`;
                      },
                      'text/csv;charset=utf-8',
                    ),
                },
                t(lang, 'exportCsvBtn'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn',
                  dataset: { testid: 'download-project-btn' },
                  onClick: () => {
                    const jsonStr = serializeProjectJson(store.buildProjectSnapshot());
                    triggerBlobDownload(`${srcBase}.cuecheck.json`, jsonStr, 'application/json;charset=utf-8');
                    store.notify('success', 'Downloaded CueCheck project JSON (no video or credentials included).');
                  },
                },
                t(lang, 'exportProjectBtn'),
              ),
            ),
          ),
        ),
        biRes.ok && biRes.content
          ? h(
              'div',
              null,
              h('div', { className: 'cc-issue-meta', style: 'margin-bottom:4px;' }, 'Bilingual SRT preview (first 1,200 chars):'),
              h('pre', { className: 'cc-code-box' }, biRes.content.slice(0, 1200)),
            )
          : null,
      ),
      h(
        'div',
        { className: 'cc-modal-foot' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            onClick: () => {
              store.ui.modal = null;
              store.clearToast();
            },
          },
          t(lang, 'close'),
        ),
      ),
    ),
  );
}

function renderBatchShiftModal(store: CueCheckStore): HTMLElement {
  const lang = store.ui.uiLanguage;
  const preview = store.getBatchShiftPreview();
  const canSubmit = store.ui.batchShiftUnlockedOnly ? preview.canApplyUnlockedOnly : preview.canApplyAll;

  return h(
    'div',
    { className: 'cc-modal-backdrop', dataset: { testid: 'batch-shift-modal' }, onClick: (e: Event) => closeOnBackdrop(store, e) },
    h(
      'div',
      { className: 'cc-modal', role: 'dialog', 'aria-modal': 'true' },
      h(
        'div',
        { className: 'cc-modal-head' },
        h('h3', null, lang === 'zh-CN' ? '批量时间轴偏移（原子预演）' : 'Batch Millisecond Time Shift (Atomic Preview)'),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => {
              store.ui.modal = null;
              store.clearToast();
            },
          },
          t(lang, 'close'),
        ),
      ),
      h(
        'div',
        { className: 'cc-modal-body' },
        h(
          'div',
          { className: 'cc-field-grid' },
          h('label', null, lang === 'zh-CN' ? '目标轨道' : 'Target track'),
          h(
            'select',
            {
              className: 'cc-select',
              value: store.ui.batchShiftTrack,
              onChange: (e: Event) => {
                store.ui.batchShiftTrack = (e.target as HTMLSelectElement).value as 'source' | 'target';
                store.notify('info', 'Recalculated shift preview.');
              },
            },
            h('option', { value: 'source' }, t(lang, 'sourceTrack')),
            h('option', { value: 'target' }, t(lang, 'targetTrack')),
          ),
          h('label', null, lang === 'zh-CN' ? '偏移毫秒（可负）' : 'Shift delta (ms, negative allowed)'),
          h('input', {
            type: 'number',
            className: 'cc-input mono',
            dataset: { testid: 'batch-shift-delta' },
            value: String(store.ui.batchShiftDeltaMs),
            step: '100',
            onChange: (e: Event) => {
              store.ui.batchShiftDeltaMs = Number((e.target as HTMLInputElement).value || 0);
              store.notify('info', 'Updated batch shift preview.');
            },
          }),
        ),
        h(
          'label',
          { style: 'display:flex;align-items:center;gap:6px;font-size:12px;' },
          h('input', {
            type: 'checkbox',
            checked: store.ui.batchShiftUnlockedOnly,
            onChange: (e: Event) => {
              store.ui.batchShiftUnlockedOnly = (e.target as HTMLInputElement).checked;
              store.notify('info', 'Updated lock handling mode.');
            },
          }),
          lang === 'zh-CN'
            ? '显式改为仅偏移未锁定项（保留已锁定时间码不变）'
            : 'Explicitly shift unlocked cues only (leave locked cues untouched)',
        ),
        h(
          'div',
          { className: 'cc-panel-section' },
          h('div', null, `Affected cues: ${preview.affectedIds.length}`),
          h('div', null, `Locked cues in range: ${preview.lockedIds.length}`),
          h('div', null, `Negative timestamp conflicts: ${preview.negativeIds.length}`),
          h('div', null, `Estimated new same-track overlaps: ${preview.newOverlapsCount}`),
          preview.blockReason && !canSubmit
            ? h('div', { className: 'cc-badge error', style: 'white-space:normal;' }, preview.blockReason)
            : h('div', { className: 'cc-badge ok' }, 'Atomic validation passed — safe to apply.'),
        ),
      ),
      h(
        'div',
        { className: 'cc-modal-foot' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            onClick: () => {
              store.ui.modal = null;
              store.clearToast();
            },
          },
          t(lang, 'close'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            dataset: { testid: 'apply-batch-shift-btn' },
            disabled: !canSubmit || store.ui.batchShiftDeltaMs === 0,
            onClick: () => store.executeBatchShift(),
          },
          t(lang, 'apply'),
        ),
      ),
    ),
  );
}

function renderMetadataModal(store: CueCheckStore): HTMLElement {
  const lang = store.ui.uiLanguage;
  const track = store.ui.metadataTrackTarget;
  const items = track === 'source' ? store.data.sourceUnsupportedMeta : store.data.targetUnsupportedMeta;

  return h(
    'div',
    { className: 'cc-modal-backdrop', onClick: (e: Event) => closeOnBackdrop(store, e) },
    h(
      'div',
      { className: 'cc-modal', role: 'dialog', 'aria-modal': 'true' },
      h(
        'div',
        { className: 'cc-modal-head' },
        h('h3', null, lang === 'zh-CN' ? '检测到未支持的样式或定位元数据' : 'Unsupported VTT/SRT Metadata Detected'),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => {
              store.ui.modal = null;
              store.clearToast();
            },
          },
          t(lang, 'close'),
        ),
      ),
      h(
        'div',
        { className: 'cc-modal-body' },
        h('p', { style: 'margin:0;' }, t(lang, 'metadataWarnBanner')),
        h(
          'div',
          { className: 'cc-code-box' },
          items.map((m) => `Line ${m.line} [${m.kind}]: ${m.snippet}`).join('\n') || 'None',
        ),
      ),
      h(
        'div',
        { className: 'cc-modal-foot' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            onClick: () => {
              store.ui.modal = null;
              store.clearToast();
            },
          },
          lang === 'zh-CN' ? '保持原样继续' : 'Keep Original Text',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            onClick: () => store.confirmLossyPlainTextCopy(track),
          },
          t(lang, 'makeLossyCopy'),
        ),
      ),
    ),
  );
}

function renderBindModal(store: CueCheckStore): HTMLElement {
  const lang = store.ui.uiLanguage;
  const srcId = store.ui.bindSourceCueId;
  const srcCue = store.data.sourceCues.find((c) => c.id === srcId);
  const cands = srcId ? store.alignment.candidatesBySource[srcId] ?? [] : [];
  const linkedTargetIds = new Set(store.alignment.links.filter((l) => l.sourceId === srcId).map((l) => l.targetId));

  return h(
    'div',
    { className: 'cc-modal-backdrop', dataset: { testid: 'bind-modal' }, onClick: (e: Event) => closeOnBackdrop(store, e) },
    h(
      'div',
      { className: 'cc-modal', role: 'dialog', 'aria-modal': 'true' },
      h(
        'div',
        { className: 'cc-modal-head' },
        h('h3', null, lang === 'zh-CN' ? '手动绑定与候选管理' : 'Manual Alignment Binding & Candidates'),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => {
              store.ui.modal = null;
              store.clearToast();
            },
          },
          t(lang, 'close'),
        ),
      ),
      h(
        'div',
        { className: 'cc-modal-body' },
        srcCue
          ? h(
              'div',
              { className: 'cc-panel-section' },
              h('strong', { className: 'mono' }, `${formatTimestamp(srcCue.startMs, 'vtt')} --> ${formatTimestamp(srcCue.endMs, 'vtt')}`),
              h('div', null, srcCue.text),
            )
          : null,
        h('strong', null, lang === 'zh-CN' ? '时间相交候选' : 'Overlapping Candidates'),
        cands.length === 0
          ? h('div', { className: 'cc-issue-meta' }, lang === 'zh-CN' ? '无时间重叠候选。' : 'No overlapping target candidates.')
          : h(
              'div',
              { style: 'display:flex;flex-direction:column;gap:6px;' },
              ...cands.map((cand) => {
                const tCue = store.data.targetCues.find((c) => c.id === cand.targetId);
                if (!tCue) return null;
                const isLinked = linkedTargetIds.has(tCue.id);
                return h(
                  'div',
                  { className: 'cc-glossary-row' },
                  h(
                    'div',
                    null,
                    h('div', { className: 'mono' }, `Score ${(cand.score * 100).toFixed(1)}% · Δ ${cand.startDeltaMs}ms · ${formatTimestamp(tCue.startMs, 'vtt')}`),
                    h('div', null, tCue.text || '(blank)'),
                  ),
                  isLinked
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn-xs btn-danger',
                          onClick: () => store.manualUnbind(srcCue!.id, tCue.id),
                        },
                        t(lang, 'unbindManual'),
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn-xs btn-primary',
                          onClick: () => store.manualBind(srcCue!.id, tCue.id),
                        },
                        t(lang, 'bindManual'),
                      ),
                );
              }),
            ),
        h('strong', null, lang === 'zh-CN' ? '所有译文轨条目（可跨时间手工绑定）' : 'All Target Cues (Manual Bind Any)'),
        h(
          'div',
          { style: 'max-height:180px;overflow:auto;display:flex;flex-direction:column;gap:4px;' },
          ...store.data.targetCues.slice(0, 60).map((tCue, idx) => {
            const isLinked = linkedTargetIds.has(tCue.id);
            return h(
              'div',
              { className: 'cc-glossary-row' },
              h('div', null, `#${idx + 1} [${formatTimestamp(tCue.startMs, 'vtt')}] ${tCue.text.slice(0, 48)}`),
              isLinked
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-xs btn-danger',
                      onClick: () => srcCue && store.manualUnbind(srcCue.id, tCue.id),
                    },
                    t(lang, 'unbindManual'),
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-xs',
                      onClick: () => srcCue && store.manualBind(srcCue.id, tCue.id),
                    },
                    t(lang, 'bindManual'),
                  ),
            );
          }),
        ),
      ),
    ),
  );
}

function renderAiConfirmModal(store: CueCheckStore, highCost: boolean): HTMLElement {
  const lang = store.ui.uiLanguage;
  const env = store.ui.aiPreviewEnvelope;
  const est = store.ui.aiPreviewEstimate;
  if (!env || !est) return h('div');

  const canRun = store.bridge.canInvokeAi();

  return h(
    'div',
    { className: 'cc-modal-backdrop', dataset: { testid: 'ai-confirm-modal' }, onClick: (e: Event) => closeOnBackdrop(store, e) },
    h(
      'div',
      { className: 'cc-modal', role: 'dialog', 'aria-modal': 'true' },
      h(
        'div',
        { className: 'cc-modal-head' },
        h(
          'h3',
          null,
          highCost
            ? lang === 'zh-CN'
              ? '高消耗二次确认（预估 > 20 Energy）'
              : 'High Energy Confirmation (>20 Estimated Energy)'
            : lang === 'zh-CN'
              ? '确认发送至 Anna AI（仅所选脱敏片段）'
              : 'Confirm Opt-In Anna AI Request (Sanitized Selection Only)',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => {
              store.ui.modal = null;
              store.clearToast();
            },
          },
          t(lang, 'close'),
        ),
      ),
      h(
        'div',
        { className: 'cc-modal-body' },
        h(
          'div',
          { className: highCost ? 'cc-badge error' : 'cc-badge accent', style: 'white-space:normal;' },
          `Mode: ${env.mode} · Selected items: ${est.itemCount} · Estimated cost: ~${est.estimatedEnergy} Energy (${est.tierLabel})`,
        ),
        h('div', { className: 'cc-issue-meta' }, est.basisNote),
        h(
          'div',
          { className: 'cc-badge ok', style: 'white-space:normal;' },
          lang === 'zh-CN'
            ? '隐私边界已生效：仅发送不透明 ID、所选原文/译文、字数上限与受保护术语；不发送文件名、视频、时间码或整份工程。'
            : 'Privacy boundary active: only opaque IDs, selected text, maxChars, and protected terms are sent. No filenames, video, timecodes, or full project.',
        ),
        !canRun
          ? h(
              'div',
              { className: 'cc-badge warn', style: 'white-space:normal;' },
              lang === 'zh-CN'
                ? '当前未连接 Anna 模型宿主或已禁用模型，确认按钮已停用；请继续使用 0 Energy 本地手工校对与免费导出。'
                : 'Anna AI host is offline or disabled in this session. Continue using all 0-Energy local editing and free exports.',
            )
          : null,
        h('div', { className: 'cc-issue-meta' }, 'Exact sanitized JSON payload to send:'),
        h('pre', { className: 'cc-code-box', dataset: { testid: 'ai-payload-preview' } }, JSON.stringify(env, null, 2)),
      ),
      h(
        'div',
        { className: 'cc-modal-foot' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            dataset: { testid: 'ai-cancel-preview-btn' },
            onClick: () => {
              store.ui.modal = null;
              store.ui.aiPreviewEnvelope = null;
              store.ui.aiPreviewGuard = null;
              store.notify('info', 'Cancelled AI preview (0 requests sent).');
            },
          },
          t(lang, 'aiCancel'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            dataset: { testid: 'ai-confirm-send-btn' },
            disabled: !canRun,
            onClick: () => void store.confirmAndRunAi(),
          },
          t(lang, 'aiConfirmSend'),
        ),
      ),
    ),
  );
}
