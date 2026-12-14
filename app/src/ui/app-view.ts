import {
  computeLineMetrics,
  formatDurationSeconds,
  formatTimestamp,
  parseFlexibleTimestamp,
} from '../core/index.js';
import type { AiAssistMode, CueRecord, TrackId } from '../core/types.js';
import { t } from '../i18n/messages.js';
import { h, readFileBytes, triggerBlobDownload } from './dom-helpers.js';
import { renderActiveModal } from './modals.js';
import type { BilingualRow, CueCheckStore } from './state.js';

export class CueCheckAppView {
  private root: HTMLElement;
  private store: CueCheckStore;
  private persistentVideoEl: HTMLVideoElement;
  private overlaySrcEl: HTMLElement;
  private overlayTgtEl: HTMLElement;
  private videoTimeBadge: HTMLElement;
  private isComposing = false;
  private pendingRenderAfterCompose = false;
  private pendingTextEdit: { track: TrackId; cueId: string; value: string; timer: number } | null = null;

  // Hidden reusable file inputs so real Playwright setInputFiles & user clicks work cleanly
  private sourceFileInput: HTMLInputElement;
  private targetFileInput: HTMLInputElement;
  private projectFileInput: HTMLInputElement;
  private videoFileInput: HTMLInputElement;
  private glossaryFileInput: HTMLInputElement;

  constructor(root: HTMLElement, store: CueCheckStore) {
    this.root = root;
    this.store = store;

    this.persistentVideoEl = document.createElement('video');
    this.persistentVideoEl.controls = true;
    this.persistentVideoEl.playsInline = true;
    this.persistentVideoEl.preload = 'metadata';

    this.overlaySrcEl = h('div', { className: 'cc-caption-line source', dataset: { testid: 'video-overlay-source' } });
    this.overlayTgtEl = h('div', { className: 'cc-caption-line target', dataset: { testid: 'video-overlay-target' } });
    this.videoTimeBadge = h('span', { className: 'cc-badge mono', dataset: { testid: 'video-time-badge' } }, '00:00:00.000');

    this.sourceFileInput = this.makeFileInput('input-source-file', '.srt,.vtt,text/plain', async (file) => {
      await this.handleTrackUpload(file, 'source');
    });
    this.targetFileInput = this.makeFileInput('input-target-file', '.srt,.vtt,text/plain', async (file) => {
      await this.handleTrackUpload(file, 'target');
    });
    this.projectFileInput = this.makeFileInput('input-project-file', '.json,application/json', async (file) => {
      try {
        const text = await file.text();
        this.store.restoreFromProjectJson(text);
      } catch (err) {
        this.store.notify('error', err instanceof Error ? err.message : String(err));
      }
    });
    this.videoFileInput = this.makeFileInput('input-video-file', 'video/*', async (file) => {
      this.store.ui.videoOpen = true;
      this.store.video.loadFile(file);
      this.store.notify('success', `Loaded local video: ${file.name} (local playback only, never uploaded).`);
    });
    this.glossaryFileInput = this.makeFileInput('input-glossary-file', '.json,application/json', async (file) => {
      try {
        this.store.importGlossaryJson(await file.text());
      } catch (err) {
        this.store.notify('error', err instanceof Error ? err.message : String(err));
      }
    });

    document.body.append(
      this.sourceFileInput,
      this.targetFileInput,
      this.projectFileInput,
      this.videoFileInput,
      this.glossaryFileInput,
    );

    this.store.video.attachElement(this.persistentVideoEl, () => this.syncVideoOverlayDom());
    this.store.subscribe(() => this.requestRender());

    // Keep elapsed timer live when AI request exceeds 3 seconds
    setInterval(() => {
      if (this.store.ui.aiRunning && this.store.ui.aiRunningSinceMs) {
        const sec = Math.floor((Date.now() - this.store.ui.aiRunningSinceMs) / 1000);
        const badge = this.root.querySelector('[data-testid="ai-elapsed-indicator"]');
        if (badge && sec >= 3) {
          badge.textContent = `Running (${sec}s)…`;
        }
      }
    }, 1000);
  }

  private makeFileInput(testId: string, accept: string, handler: (file: File) => Promise<void>): HTMLInputElement {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.className = 'hidden-input';
    inp.dataset.testid = testId;
    inp.addEventListener('change', async () => {
      const file = inp.files?.[0];
      inp.value = '';
      if (file) await handler(file);
    });
    return inp;
  }

  private async handleTrackUpload(file: File, track: TrackId): Promise<void> {
    if (this.store.ui.dirty && (track === 'source' ? this.store.data.sourceCues.length > 0 : this.store.data.targetCues.length > 0)) {
      const proceed = window.confirm(
        this.store.ui.uiLanguage === 'zh-CN'
          ? '当前轨道有未保存修改，确定用新文件替换吗？'
          : 'You have unsaved changes. Replace this track with the newly selected file?',
      );
      if (!proceed) return;
    }
    try {
      const bytes = await readFileBytes(file);
      this.store.importTrackFromBytes(bytes, file.name, track);
    } catch (err) {
      this.store.notify('error', err instanceof Error ? err.message : String(err));
    }
  }

  private syncVideoOverlayDom(): void {
    const ov = this.store.video.computeOverlay(this.store.data.sourceCues, this.store.data.targetCues);
    this.videoTimeBadge.textContent = formatTimestamp(ov.effectiveCueTimeMs, 'vtt');
    this.overlaySrcEl.textContent = ov.activeSourceText;
    this.overlaySrcEl.style.display = ov.activeSourceText ? 'block' : 'none';
    this.overlayTgtEl.textContent = ov.activeTargetText;
    this.overlayTgtEl.style.display = ov.activeTargetText ? 'block' : 'none';

    const playingSet = new Set([...ov.activeSourceIds, ...ov.activeTargetIds]);
    this.root.querySelectorAll<HTMLElement>('.cc-row').forEach((row) => {
      const sid = row.dataset.sourceId || '';
      const tid = row.dataset.targetId || '';
      row.classList.toggle('playing', Boolean((sid && playingSet.has(sid)) || (tid && playingSet.has(tid))));
    });

    const errBox = this.root.querySelector<HTMLElement>('[data-testid="video-error-banner"]');
    if (errBox) {
      errBox.textContent = this.store.video.errorMessage;
      errBox.style.display = this.store.video.errorMessage ? 'block' : 'none';
    }
  }

  requestRender(): void {
    if (this.isComposing) {
      this.pendingRenderAfterCompose = true;
      return;
    }
    this.render();
  }

  render(): void {
    // Preserve scroll position & active input focus key across re-renders
    const prevScroll = this.root.querySelector<HTMLElement>('.cc-rows-scroll')?.scrollTop ?? 0;
    const activeEl = document.activeElement as HTMLElement | null;
    const focusKey = activeEl?.dataset?.focusKey ?? null;
    const selStart = activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLInputElement ? activeEl.selectionStart : null;
    const selEnd = activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLInputElement ? activeEl.selectionEnd : null;

    document.documentElement.dataset.theme = this.store.ui.theme;
    document.documentElement.lang = this.store.ui.uiLanguage;

    const lang = this.store.ui.uiLanguage;
    const openIssues = this.store.issues.filter((i) => !i.ignored);
    const errorCount = openIssues.filter((i) => i.severity === 'error').length;
    const warnCount = openIssues.filter((i) => i.severity === 'warning').length;

    const shell = h(
      'div',
      { className: 'cc-shell' },
      this.renderTopBar(lang),
      this.renderSubBar(lang, errorCount, warnCount),
      this.renderToast(),
      this.store.ui.videoOpen ? this.renderVideoDock(lang) : null,
      h(
        'main',
        { className: 'cc-workspace' },
        this.renderEditorPane(lang),
        this.renderSidePane(lang, openIssues.length, errorCount, warnCount),
      ),
      this.renderStatusBar(lang, openIssues.length),
      this.renderMobileBar(lang, openIssues.length),
      renderActiveModal(this.store),
    );

    this.root.replaceChildren(shell);
    this.syncVideoOverlayDom();

    // Restore scroll position
    const nextScrollEl = this.root.querySelector<HTMLElement>('.cc-rows-scroll');
    if (nextScrollEl) nextScrollEl.scrollTop = prevScroll;

    // Restore focus if editing a field
    if (focusKey) {
      const target = this.root.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusKey)}"]`);
      if (target) {
        target.focus({ preventScroll: true });
        if (
          (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) &&
          selStart !== null &&
          selEnd !== null
        ) {
          try {
            target.setSelectionRange(selStart, selEnd);
          } catch {
            // Non-text inputs ignore selection range
          }
        }
      }
    }
  }

  private flushActiveEditor(): void {
    if (this.pendingTextEdit) {
      const { track, cueId, value, timer } = this.pendingTextEdit;
      clearTimeout(timer);
      this.pendingTextEdit = null;
      this.store.updateCueText(track, cueId, value);
    }
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLTextAreaElement && activeEl.dataset.focusKey?.startsWith('text:')) {
      const parts = activeEl.dataset.focusKey.split(':');
      const trk = parts[1] as TrackId;
      const cid = parts.slice(2).join(':');
      if (trk && cid) this.store.updateCueText(trk, cid, activeEl.value);
    } else if (activeEl instanceof HTMLInputElement) {
      if (activeEl.dataset.focusKey?.startsWith('start:') || activeEl.dataset.focusKey?.startsWith('end:')) {
        activeEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  }

  private renderTopBar(lang: 'en' | 'zh-CN'): HTMLElement {
    const s = this.store;
    const hasAnyCues = s.data.sourceCues.length > 0 || s.data.targetCues.length > 0;
    return h(
      'header',
      { className: 'cc-topbar' },
      h(
        'div',
        { className: 'cc-brand-group' },
        h('img', { className: 'cc-logo', src: './app-icon.svg', alt: 'CueCheck' }),
        h(
          'div',
          { className: 'cc-title-wrap' },
          h('h1', { className: 'cc-app-name' }, 'CueCheck'),
          h('span', { className: 'cc-project-name', title: s.data.projectName }, s.data.projectName),
          s.data.isSampleProject ? h('span', { className: 'cc-badge accent' }, t(lang, 'sampleBadge')) : null,
          s.ui.dirty ? h('span', { className: 'cc-badge warn', dataset: { testid: 'unsaved-badge' } }, t(lang, 'unsavedBadge')) : null,
        ),
      ),
      h(
        'div',
        { className: 'cc-toolbar-actions' },
        h(
          'button',
          { type: 'button', className: 'btn', dataset: { testid: 'btn-import-source' }, onClick: () => this.sourceFileInput.click() },
          t(lang, 'importSource'),
        ),
        h(
          'button',
          { type: 'button', className: 'btn', dataset: { testid: 'btn-import-target' }, onClick: () => this.targetFileInput.click() },
          t(lang, 'importTarget'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            dataset: { testid: 'btn-load-sample' },
            onClick: () => {
              if (s.ui.dirty && !window.confirm('Discard unsaved edits and load built-in sample?')) return;
              s.loadDemoSample();
            },
          },
          t(lang, 'loadSample'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            dataset: { testid: 'btn-new-blank' },
            onClick: () => {
              if (s.ui.dirty && !window.confirm('Discard unsaved edits and open empty workspace?')) return;
              s.startBlankProject();
            },
          },
          t(lang, 'newBlank'),
        ),
        h('span', { className: 'cc-divider-v' }),
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            dataset: { testid: 'btn-undo' },
            disabled: !s.history.canUndo(),
            onClick: () => s.undo(),
          },
          t(lang, 'undo'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            dataset: { testid: 'btn-redo' },
            disabled: !s.history.canRedo(),
            onClick: () => s.redo(),
          },
          t(lang, 'redo'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            dataset: { testid: 'btn-save-project' },
            onClick: () => {
              this.flushActiveEditor();
              void s.saveProjectLocally();
            },
          },
          t(lang, 'saveProject'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            dataset: { testid: 'btn-open-project' },
            onClick: () => this.projectFileInput.click(),
          },
          t(lang, 'importProject'),
        ),
        h('span', { className: 'cc-divider-v' }),
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            dataset: { testid: 'btn-toggle-video' },
            onClick: () => {
              s.ui.videoOpen = !s.ui.videoOpen;
              s.notify('info', s.ui.videoOpen ? 'Video preview panel expanded.' : 'Video preview panel collapsed.');
            },
          },
          s.ui.videoOpen ? t(lang, 'hideVideo') : t(lang, 'videoPreview'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            dataset: { testid: 'btn-toggle-lang' },
            onClick: () => {
              s.ui.uiLanguage = s.ui.uiLanguage === 'en' ? 'zh-CN' : 'en';
              s.notify('info', s.ui.uiLanguage === 'zh-CN' ? '已切换至简体中文界面。' : 'Switched interface to English.');
            },
          },
          lang === 'en' ? '中文' : 'EN',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-icon',
            'aria-label': 'Toggle light/dark theme',
            dataset: { testid: 'btn-toggle-theme' },
            onClick: () => {
              s.ui.theme = s.ui.theme === 'light' ? 'dark' : 'light';
              s.clearToast();
            },
          },
          s.ui.theme === 'light' ? 'Dark' : 'Light',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            dataset: { testid: 'btn-open-export' },
            disabled: !hasAnyCues,
            onClick: () => {
              this.flushActiveEditor();
              s.ui.modal = 'export';
              s.clearToast();
            },
          },
          t(lang, 'exportBtn'),
        ),
      ),
    );
  }

  private renderSubBar(lang: 'en' | 'zh-CN', errorCount: number, warnCount: number): HTMLElement {
    const s = this.store;
    const matches = this.getSearchMatchedRowIndices();

    return h(
      'div',
      { className: 'cc-subbar' },
      h(
        'div',
        { className: 'cc-subbar-left' },
        h('input', {
          type: 'search',
          className: 'cc-input cc-search-input',
          placeholder: t(lang, 'findPlaceholder'),
          dataset: { testid: 'search-input', focusKey: 'global-search' },
          value: s.ui.searchQuery,
          onInput: (e: Event) => {
            s.ui.searchQuery = (e.target as HTMLInputElement).value;
            s.ui.searchMatchIndex = 0;
            this.render();
          },
        }),
        s.ui.searchQuery
          ? h(
              'span',
              { className: 'cc-badge mono' },
              `${matches.length > 0 ? s.ui.searchMatchIndex + 1 : 0}/${matches.length}`,
            )
          : null,
        s.ui.searchQuery && matches.length > 0
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn btn-xs',
                onClick: () => {
                  s.ui.searchMatchIndex = (s.ui.searchMatchIndex + 1) % matches.length;
                  const row = s.rows[matches[s.ui.searchMatchIndex]!];
                  if (row) {
                    const cue = row.sourceCue || row.targetCue;
                    if (cue) s.jumpToCue(cue.track, cue.id);
                  }
                },
              },
              'Find Next',
            )
          : null,
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            dataset: { testid: 'btn-swap-lang' },
            onClick: () => s.swapLanguages(),
          },
          `${s.data.sourceLanguage} → ${s.data.targetLanguage} (${t(lang, 'swapDirection')})`,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            dataset: { testid: 'btn-batch-shift' },
            disabled: s.data.sourceCues.length === 0 && s.data.targetCues.length === 0,
            onClick: () => {
              this.flushActiveEditor();
              s.ui.modal = 'batch_shift';
              s.clearToast();
            },
          },
          t(lang, 'batchShift'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => {
              const last = s.data.sourceCues[s.data.sourceCues.length - 1];
              const start = last ? last.endMs + 100 : 0;
              s.addCue('source', start, start + 2000, '');
            },
          },
          t(lang, 'addCueSource'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => {
              const last = s.data.targetCues[s.data.targetCues.length - 1];
              const start = last ? last.endMs + 100 : 0;
              s.addCue('target', start, start + 2000, '');
            },
          },
          t(lang, 'addCueTarget'),
        ),
      ),
      h(
        'div',
        { className: 'cc-subbar-right' },
        h('span', { className: 'cc-badge mono' }, `S:${s.data.sourceCues.length} · T:${s.data.targetCues.length}`),
        errorCount > 0 ? h('span', { className: 'cc-badge error mono' }, `${errorCount} ERR`) : null,
        warnCount > 0 ? h('span', { className: 'cc-badge warn mono' }, `${warnCount} WARN`) : null,
        errorCount === 0 && warnCount === 0 && (s.data.sourceCues.length > 0 || s.data.targetCues.length > 0)
          ? h('span', { className: 'cc-badge ok' }, '0 Issues')
          : null,
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft btn-xs',
            dataset: { testid: 'btn-next-issue-top' },
            disabled: s.getFilteredIssues().length === 0,
            onClick: () => s.stepIssue(1),
          },
          t(lang, 'nextIssue'),
        ),
      ),
    );
  }

  private renderToast(): HTMLElement | null {
    const toast = this.store.ui.toast;
    if (!toast) return null;
    return h(
      'div',
      { className: `cc-toast ${toast.kind}`, role: 'status', 'aria-live': 'polite', dataset: { testid: 'status-toast' } },
      h('span', null, toast.text),
      h('button', { type: 'button', className: 'btn btn-xs', onClick: () => this.store.clearToast() }, '×'),
    );
  }

  private renderVideoDock(lang: 'en' | 'zh-CN'): HTMLElement {
    const s = this.store;
    const hasVideo = Boolean(s.video.getObjectUrl());
    const activeCue =
      s.data.sourceCues.find((c) => c.id === s.ui.activeCueId) ||
      s.data.targetCues.find((c) => c.id === s.ui.activeCueId) ||
      null;

    const stage = h(
      'div',
      { className: 'cc-video-stage', dataset: { testid: 'video-stage' } },
      hasVideo ? this.persistentVideoEl : h('div', { className: 'cc-video-empty' }, t(lang, 'videoNoFile')),
      hasVideo ? h('div', { className: 'cc-video-overlay' }, this.overlaySrcEl, this.overlayTgtEl) : null,
    );

    return h(
      'section',
      { className: 'cc-video-dock', dataset: { testid: 'video-dock' }, 'aria-label': 'Local video preview' },
      stage,
      h(
        'div',
        { className: 'cc-video-controls' },
        h(
          'div',
          { className: 'cc-video-row' },
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-xs',
              dataset: { testid: 'btn-choose-video' },
              onClick: () => this.videoFileInput.click(),
            },
            t(lang, 'videoChoose'),
          ),
          hasVideo
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-xs btn-danger',
                  dataset: { testid: 'btn-close-video' },
                  onClick: () => {
                    s.video.unload();
                    s.notify('info', 'Unloaded local video and revoked ObjectURL.');
                  },
                },
                t(lang, 'videoClose'),
              )
            : null,
          s.video.fileName ? h('span', { className: 'cc-badge' }, s.video.fileName) : null,
          this.videoTimeBadge,
        ),
        h(
          'div',
          { className: 'cc-video-row' },
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-xs',
              dataset: { testid: 'btn-video-play' },
              disabled: !hasVideo,
              onClick: () => s.video.togglePlayPause(),
            },
            'Play / Pause',
          ),
          h(
            'button',
            {
              type: 'button',
              className: `btn btn-xs ${s.video.loopEnabled ? 'btn-soft' : ''}`,
              dataset: { testid: 'btn-video-loop' },
              disabled: !hasVideo,
              onClick: () => {
                s.video.loopEnabled = !s.video.loopEnabled;
                if (activeCue) s.video.setLoopRange({ startMs: activeCue.startMs, endMs: activeCue.endMs });
                s.notify('info', s.video.loopEnabled ? 'Single-cue loop enabled.' : 'Single-cue loop disabled.');
              },
            },
            `${t(lang, 'videoLoop')}: ${s.video.loopEnabled ? 'ON' : 'OFF'}`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-xs',
              dataset: { testid: 'btn-video-audition' },
              disabled: !hasVideo || !activeCue,
              onClick: () => {
                if (activeCue) s.video.auditionCue(activeCue.startMs, activeCue.endMs, 1000);
              },
            },
            t(lang, 'videoAudition'),
          ),
          h(
            'label',
            { className: 'cc-issue-meta', style: 'display:inline-flex;align-items:center;gap:4px;' },
            'Speed',
            h(
              'select',
              {
                className: 'cc-select',
                dataset: { testid: 'video-speed-select' },
                value: String(s.video.playbackRate),
                onChange: (e: Event) => {
                  s.video.setPlaybackRate(Number((e.target as HTMLSelectElement).value));
                  this.render();
                },
              },
              ...[0.75, 1, 1.25, 1.5, 2].map((r) => h('option', { value: String(r) }, `${r}x`)),
            ),
          ),
          h(
            'label',
            { className: 'cc-issue-meta', style: 'display:inline-flex;align-items:center;gap:4px;' },
            t(lang, 'videoOffsetLabel'),
            h('input', {
              type: 'number',
              className: 'cc-input mono',
              style: 'width:76px;height:24px;',
              dataset: { testid: 'video-offset-input' },
              value: String(s.video.previewOffsetMs),
              step: '50',
              onChange: (e: Event) => {
                s.video.setPreviewOffsetMs(Number((e.target as HTMLInputElement).value || 0));
              },
            }),
          ),
        ),
        h(
          'div',
          {
            className: 'cc-badge error',
            dataset: { testid: 'video-error-banner' },
            style: s.video.errorMessage ? 'white-space:normal;' : 'display:none;',
          },
          s.video.errorMessage,
        ),
        h(
          'div',
          { className: 'cc-issue-meta' },
          lang === 'zh-CN'
            ? '纯预览偏移仅用于视频回放对齐，绝不修改导出字幕时间码；点击任意字幕行自动跳转至该句起点。'
            : 'Preview offset affects video playback only and never alters exported timestamps. Click any row to seek.',
        ),
      ),
    );
  }

  private renderEditorPane(lang: 'en' | 'zh-CN'): HTMLElement {
    const s = this.store;
    const isEmpty = s.data.sourceCues.length === 0 && s.data.targetCues.length === 0;

    if (isEmpty) {
      return h('section', { className: 'cc-editor-pane' }, this.renderEmptyDropStage(lang));
    }

    const totalRows = s.rows.length;
    const totalPages = Math.max(1, Math.ceil(totalRows / s.ui.pageSize));
    const startIdx = s.ui.pageIndex * s.ui.pageSize;
    const pageRows = s.rows.slice(startIdx, startIdx + s.ui.pageSize);

    // Map cueId -> worst active severity for fast left status bar
    const cueSeverity = new Map<string, 'error' | 'warning'>();
    for (const iss of s.issues) {
      if (iss.ignored) continue;
      if (iss.severity === 'error') {
        cueSeverity.set(iss.cueId, 'error');
      } else if (iss.severity === 'warning' && cueSeverity.get(iss.cueId) !== 'error') {
        cueSeverity.set(iss.cueId, 'warning');
      }
    }

    const metaBanner =
      s.data.sourceUnsupportedMeta.length > 0 || s.data.targetUnsupportedMeta.length > 0
        ? h(
            'div',
            { className: 'cc-toast warning' },
            h('span', null, t(lang, 'metadataWarnBanner')),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-xs',
                onClick: () => {
                  s.ui.metadataTrackTarget = s.data.targetUnsupportedMeta.length > 0 ? 'target' : 'source';
                  s.ui.modal = 'metadata_warning';
                  s.clearToast();
                },
              },
              lang === 'zh-CN' ? '查看明细 / 另存纯文本副本' : 'Inspect / Plain-Text Copy',
            ),
          )
        : null;

    return h(
      'section',
      { className: 'cc-editor-pane', 'aria-label': 'Bilingual subtitle editor' },
      metaBanner,
      h(
        'div',
        { className: 'cc-grid-header' },
        h('div', null, '# / Sel'),
        h('div', null, `${t(lang, 'sourceTrack')} (${s.data.sourceLanguage}) · ${s.data.sourceFileName || 'Unsaved'}`),
        h('div', null, lang === 'zh-CN' ? '对齐 / 操作' : 'Alignment'),
        h('div', null, `${t(lang, 'targetTrack')} (${s.data.targetLanguage}) · ${s.data.targetFileName || 'Unsaved'}`),
      ),
      h(
        'div',
        { className: 'cc-rows-scroll', dataset: { testid: 'rows-scroll' } },
        ...pageRows.map((row, idx) => this.renderBilingualRow(row, startIdx + idx + 1, cueSeverity, lang)),
      ),
      totalPages > 1
        ? h(
            'div',
            { className: 'cc-pager' },
            h('span', { className: 'mono' }, `Rows ${startIdx + 1}–${Math.min(totalRows, startIdx + s.ui.pageSize)} of ${totalRows}`),
            h(
              'div',
              { style: 'display:flex;gap:6px;align-items:center;' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-xs',
                  disabled: s.ui.pageIndex <= 0,
                  onClick: () => {
                    s.ui.pageIndex = Math.max(0, s.ui.pageIndex - 1);
                    this.render();
                  },
                },
                'Prev Page',
              ),
              h('span', { className: 'mono' }, `${s.ui.pageIndex + 1} / ${totalPages}`),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-xs',
                  disabled: s.ui.pageIndex >= totalPages - 1,
                  onClick: () => {
                    s.ui.pageIndex = Math.min(totalPages - 1, s.ui.pageIndex + 1);
                    this.render();
                  },
                },
                'Next Page',
              ),
            ),
          )
        : null,
    );
  }

  private renderEmptyDropStage(lang: 'en' | 'zh-CN'): HTMLElement {
    const makeZone = (track: TrackId, title: string, input: HTMLInputElement) => {
      const zone = h(
        'div',
        {
          className: 'cc-dropzone',
          dataset: { testid: `dropzone-${track}` },
          onDragover: (e: Event) => {
            e.preventDefault();
            zone.classList.add('dragover');
          },
          onDragleave: () => zone.classList.remove('dragover'),
          onDrop: async (e: Event) => {
            e.preventDefault();
            zone.classList.remove('dragover');
            const file = (e as DragEvent).dataTransfer?.files?.[0];
            if (file) await this.handleTrackUpload(file, track);
          },
        },
        h('h3', null, title),
        h('p', null, lang === 'zh-CN' ? '支持 UTF-8 SRT 与 WebVTT，拖放文件至此或点击选择。' : 'Supports UTF-8 SRT & WebVTT. Drop file here or choose from disk.'),
        h('button', { type: 'button', className: 'btn btn-primary btn-xs', onClick: () => input.click() }, t(lang, 'chooseFile')),
      );
      return zone;
    };

    return h(
      'div',
      { className: 'cc-empty-stage', dataset: { testid: 'empty-stage' } },
      h(
        'div',
        { className: 'cc-empty-head' },
        h('h2', null, t(lang, 'noCuesTitle')),
        h('p', null, t(lang, 'noCuesDesc')),
      ),
      h(
        'div',
        { className: 'cc-drop-grid' },
        makeZone('source', t(lang, 'dropSourceTitle'), this.sourceFileInput),
        makeZone('target', t(lang, 'dropTargetTitle'), this.targetFileInput),
      ),
      h(
        'div',
        { className: 'cc-empty-footer' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft',
            dataset: { testid: 'empty-load-sample' },
            onClick: () => this.store.loadDemoSample(),
          },
          t(lang, 'loadSample'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn',
            onClick: () => this.projectFileInput.click(),
          },
          t(lang, 'importProject'),
        ),
      ),
    );
  }

  private renderBilingualRow(
    row: BilingualRow,
    displayRowNum: number,
    cueSeverity: Map<string, 'error' | 'warning'>,
    lang: 'en' | 'zh-CN',
  ): HTMLElement {
    const s = this.store;
    const isActive =
      (row.sourceCue && row.sourceCue.id === s.ui.activeCueId) ||
      (row.targetCue && row.targetCue.id === s.ui.activeCueId);

    const sevSrc = row.sourceCue ? cueSeverity.get(row.sourceCue.id) : undefined;
    const sevTgt = row.targetCue ? cueSeverity.get(row.targetCue.id) : undefined;
    const rowSevClass =
      sevSrc === 'error' || sevTgt === 'error'
        ? 'has-error'
        : sevSrc === 'warning' || sevTgt === 'warning'
          ? 'has-warning'
          : '';

    const searchQ = s.ui.searchQuery.trim().toLowerCase();
    const matchesSearch =
      searchQ.length > 0 &&
      ((row.sourceCue?.text.toLowerCase().includes(searchQ) ?? false) ||
        (row.targetCue?.text.toLowerCase().includes(searchQ) ?? false) ||
        (row.sourceCue ? formatTimestamp(row.sourceCue.startMs, 'vtt').includes(searchQ) : false));

    const indexCell = h(
      'div',
      { className: 'cc-cell cc-cell-index' },
      h('span', { className: 'cc-row-num mono' }, `#${displayRowNum}`),
      row.targetCue
        ? h(
            'label',
            { style: 'display:inline-flex;align-items:center;gap:4px;font-size:11px;cursor:pointer;' },
            h('input', {
              type: 'checkbox',
              dataset: { testid: `select-target-${row.targetIndex}` },
              checked: s.ui.selectedTargetCueIds.has(row.targetCue.id),
              onChange: (e: Event) => {
                const checked = (e.target as HTMLInputElement).checked;
                if (checked) s.ui.selectedTargetCueIds.add(row.targetCue!.id);
                else s.ui.selectedTargetCueIds.delete(row.targetCue!.id);
                this.render();
              },
            }),
            'AI',
          )
        : null,
      matchesSearch ? h('span', { className: 'cc-badge accent' }, 'Match') : null,
    );

    const sourceCell = row.sourceCue
      ? this.renderCueCell(row.sourceCue, row.sourceIndex ?? displayRowNum, 'source', lang)
      : h(
          'div',
          { className: 'cc-cell' },
          h(
            'div',
            { className: 'cc-missing-slot' },
            h('span', null, lang === 'zh-CN' ? '译文待配对（无对应原文）' : 'Target cue awaiting source pairing'),
          ),
        );

    const linkBadgeText =
      row.linkMode === 'auto'
        ? `Auto ${Math.round((row.linkScore ?? 1) * 100)}%`
        : row.linkMode === 'manual'
          ? 'Manual'
          : row.linkMode === 'ambiguous'
            ? `${row.candidateCount} cands`
            : row.linkMode === 'unpaired_source'
              ? lang === 'zh-CN'
                ? '可能漏译'
                : 'Unpaired'
              : lang === 'zh-CN'
                ? '待配对'
                : 'Unpaired';

    const linkCell = h(
      'div',
      { className: 'cc-cell cc-cell-link' },
      h(
        'span',
        {
          className: `cc-badge mono ${row.linkMode === 'unpaired_source' || row.linkMode === 'ambiguous' ? 'warn' : row.linkMode === 'manual' ? 'accent' : ''}`,
        },
        linkBadgeText,
      ),
      row.sourceCue
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn btn-xs',
              dataset: { testid: `bind-btn-s${row.sourceIndex}` },
              onClick: () => {
                s.ui.bindSourceCueId = row.sourceCue!.id;
                s.ui.modal = 'bind_dialog';
                s.clearToast();
              },
            },
            t(lang, 'bindManual'),
          )
        : null,
      row.sourceCue && row.targetCue
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn btn-xs',
              onClick: () => s.manualUnbind(row.sourceCue!.id, row.targetCue!.id),
            },
            t(lang, 'unbindManual'),
          )
        : null,
    );

    const targetCell = row.targetCue
      ? this.renderCueCell(row.targetCue, row.targetIndex ?? displayRowNum, 'target', lang)
      : h(
          'div',
          { className: 'cc-cell' },
          h(
            'div',
            { className: 'cc-missing-slot' },
            h(
              'span',
              null,
              lang === 'zh-CN'
                ? `可能漏译：暂无匹配译文${row.linkScore !== null ? `（最高交集 ${(row.linkScore * 100).toFixed(0)}%）` : ''}`
                : `Possible missing translation${row.linkScore !== null ? ` (best overlap ${(row.linkScore * 100).toFixed(0)}%)` : ''}`,
            ),
            row.sourceCue
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-primary btn-xs',
                    dataset: { testid: `add-target-for-s${row.sourceIndex}` },
                    onClick: () => {
                      const newId = s.addTargetForSource(row.sourceCue!.id, '');
                      if (newId) {
                        requestAnimationFrame(() => {
                          const el = this.root.querySelector<HTMLTextAreaElement>(
                            `[data-focus-key="text:target:${newId}"]`,
                          );
                          el?.focus();
                        });
                      }
                    },
                  },
                  t(lang, 'addTranslationHere'),
                )
              : null,
          ),
        );

    return h(
      'div',
      {
        className: `cc-row ${isActive ? 'active' : ''} ${rowSevClass}`,
        dataset: {
          testid: `bilingual-row-${displayRowNum}`,
          sourceId: row.sourceCue?.id ?? '',
          targetId: row.targetCue?.id ?? '',
        },
        onClick: (e: Event) => {
          const targetEl = e.target as HTMLElement;
          if (targetEl.closest('button, input, textarea, select')) return;
          const focusCue = row.sourceCue || row.targetCue;
          if (focusCue) s.jumpToCue(focusCue.track, focusCue.id);
        },
      },
      indexCell,
      sourceCell,
      linkCell,
      targetCell,
    );
  }

  private renderCueCell(cue: CueRecord, cueNum: number, track: TrackId, lang: 'en' | 'zh-CN'): HTMLElement {
    const s = this.store;
    const fmt = track === 'source' ? s.data.sourceFormat : s.data.targetFormat;
    const maxChars = track === 'source' ? s.data.thresholds.sourceMaxCharsPerLine : s.data.thresholds.targetMaxCharsPerLine;
    const maxCps = track === 'source' ? s.data.thresholds.sourceMaxCps : s.data.thresholds.targetMaxCps;
    const durMs = cue.endMs - cue.startMs;
    const metrics = computeLineMetrics(cue.text, durMs);
    const isModified = cue.text !== cue.originalText || cue.startMs !== cue.originalStartMs || cue.endMs !== cue.originalEndMs;
    const trackCues = track === 'source' ? s.data.sourceCues : s.data.targetCues;
    const isLastOnTrack = trackCues[trackCues.length - 1]?.id === cue.id;

    const charsPill = h(
      'span',
      { className: `cc-metric-pill ${metrics.maxLineChars > maxChars ? 'over' : ''}`, dataset: { testid: `${track}-${cueNum}-chars` } },
      `${metrics.maxLineChars}/${maxChars}ch`,
    );
    const cpsPill = h(
      'span',
      { className: `cc-metric-pill ${metrics.cps !== null && metrics.cps > maxCps ? 'over' : ''}`, dataset: { testid: `${track}-${cueNum}-cps` } },
      `${metrics.cps !== null ? metrics.cps.toFixed(1) : '--'} CPS`,
    );

    const handleTimeCommit = (which: 'start' | 'end', rawVal: string) => {
      if (cue.locked) {
        s.updateCueTime(track, cue.id, cue.startMs, cue.endMs);
        return;
      }
      const parsed = parseFlexibleTimestamp(rawVal);
      if (parsed === null) {
        s.notify('error', `Invalid timecode "${rawVal}". Use HH:MM:SS.mmm or HH:MM:SS,mmm.`);
        this.render();
        return;
      }
      const nextStart = which === 'start' ? parsed : cue.startMs;
      const nextEnd = which === 'end' ? parsed : cue.endMs;
      s.updateCueTime(track, cue.id, nextStart, nextEnd);
    };

    const startInput = h('input', {
      type: 'text',
      className: `cc-time-input mono ${cue.locked ? 'locked' : ''} ${cue.timecodeInvalid || cue.startMs < 0 ? 'invalid' : ''}`,
      dataset: { testid: `${track}-${cueNum}-start`, focusKey: `start:${track}:${cue.id}` },
      value: formatTimestamp(cue.startMs, fmt),
      readOnly: cue.locked,
      'aria-label': `${track} cue ${cueNum} start time`,
      onClick: () => {
        if (cue.locked) s.updateCueTime(track, cue.id, cue.startMs, cue.endMs);
      },
      onChange: (e: Event) => handleTimeCommit('start', (e.target as HTMLInputElement).value),
    });

    const endInput = h('input', {
      type: 'text',
      className: `cc-time-input mono ${cue.locked ? 'locked' : ''} ${cue.timecodeInvalid || cue.endMs <= cue.startMs ? 'invalid' : ''}`,
      dataset: { testid: `${track}-${cueNum}-end`, focusKey: `end:${track}:${cue.id}` },
      value: formatTimestamp(cue.endMs, fmt),
      readOnly: cue.locked,
      'aria-label': `${track} cue ${cueNum} end time`,
      onClick: () => {
        if (cue.locked) s.updateCueTime(track, cue.id, cue.startMs, cue.endMs);
      },
      onChange: (e: Event) => handleTimeCommit('end', (e.target as HTMLInputElement).value),
    });

    const textarea = h('textarea', {
      className: `cc-textarea ${isModified ? 'dirty' : ''}`,
      rows: String(Math.max(2, cue.text.split('\n').length)),
      dataset: { testid: `${track}-${cueNum}-text`, focusKey: `text:${track}:${cue.id}` },
      value: cue.text,
      'aria-label': `${track} cue ${cueNum} text`,
      onCompositionstart: () => {
        this.isComposing = true;
      },
      onCompositionend: (e: Event) => {
        this.isComposing = false;
        const val = (e.target as HTMLTextAreaElement).value;
        s.updateCueText(track, cue.id, val);
        if (this.pendingRenderAfterCompose) {
          this.pendingRenderAfterCompose = false;
          this.render();
        }
      },
      onInput: (e: Event) => {
        // Live in-place char/CPS feedback without full DOM re-render (preserves cursor, IME & native undo!)
        if (this.isComposing) return;
        const liveVal = (e.target as HTMLTextAreaElement).value;
        const live = computeLineMetrics(liveVal, durMs);
        charsPill.textContent = `${live.maxLineChars}/${maxChars}ch`;
        charsPill.classList.toggle('over', live.maxLineChars > maxChars);
        cpsPill.textContent = `${live.cps !== null ? live.cps.toFixed(1) : '--'} CPS`;
        cpsPill.classList.toggle('over', live.cps !== null && live.cps > maxCps);
      },
      onChange: (e: Event) => {
        if (this.isComposing) return;
        const val = (e.target as HTMLTextAreaElement).value;
        // Defer full DOM re-render briefly so blur->change never destroys a toolbar button mid-click!
        if (this.pendingTextEdit) clearTimeout(this.pendingTextEdit.timer);
        const timer = window.setTimeout(() => {
          this.pendingTextEdit = null;
          s.updateCueText(track, cue.id, val);
        }, 120);
        this.pendingTextEdit = { track, cueId: cue.id, value: val, timer };
      },
      onFocus: () => {
        s.ui.activeCueId = cue.id;
        s.ui.activeTrack = track;
        if (s.video.getObjectUrl()) {
          s.video.setLoopRange({ startMs: cue.startMs, endMs: cue.endMs });
          s.video.seekToCueTime(cue.startMs, false);
        }
      },
    });

    return h(
      'div',
      { className: 'cc-cell' },
      h(
        'div',
        { className: 'cc-cue-head' },
        h(
          'div',
          { className: 'cc-time-pair' },
          h('span', { className: 'cc-badge mono' }, `${track === 'source' ? 'S' : 'T'}#${cueNum}`),
          startInput,
          h('span', { className: 'mono', style: 'color:var(--ink-muted);' }, '→'),
          endInput,
        ),
        h(
          'div',
          { className: 'cc-metrics-row mono' },
          h('span', { className: 'cc-metric-pill' }, formatDurationSeconds(cue.startMs, cue.endMs)),
          charsPill,
          cpsPill,
        ),
      ),
      textarea,
      h(
        'div',
        { className: 'cc-cue-actions' },
        h(
          'button',
          {
            type: 'button',
            className: `btn btn-xs ${cue.locked ? 'btn-soft' : ''}`,
            dataset: { testid: `${track}-${cueNum}-lock` },
            onClick: () => s.toggleCueLock(track, cue.id),
          },
          cue.locked ? `🔒 ${t(lang, 'unlockTime')}` : t(lang, 'lockTime'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => s.splitCue(track, cue.id),
          },
          t(lang, 'splitCue'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            disabled: isLastOnTrack,
            onClick: () => s.mergeCueWithNext(track, cue.id),
          },
          t(lang, 'mergeNext'),
        ),
        isModified
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn btn-xs',
                onClick: () => s.revertSingleCue(track, cue.id),
              },
              t(lang, 'revertCue'),
            )
          : null,
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => s.deleteCue(track, cue.id),
          },
          t(lang, 'deleteCue'),
        ),
      ),
    );
  }

  private renderSidePane(lang: 'en' | 'zh-CN', openCount: number, errorCount: number, warnCount: number): HTMLElement {
    const s = this.store;

    return h(
      'aside',
      {
        className: `cc-side-pane ${s.ui.mobileDrawerOpen ? 'open' : ''}`,
        dataset: { testid: 'side-pane' },
        'aria-label': 'Quality checks and settings',
      },
      h(
        'div',
        { className: 'cc-drawer-close-row' },
        h('strong', null, lang === 'zh-CN' ? '质检面板与规则' : 'Quality Checks & Tools'),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            dataset: { testid: 'mobile-close-qa' },
            onClick: () => {
              s.ui.mobileDrawerOpen = false;
              this.render();
            },
          },
          t(lang, 'close'),
        ),
      ),
      h(
        'div',
        { className: 'cc-side-tabs', role: 'tablist' },
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            className: `cc-side-tab ${s.ui.sideTab === 'issues' ? 'active' : ''}`,
            dataset: { testid: 'tab-issues' },
            onClick: () => {
              s.ui.sideTab = 'issues';
              this.render();
            },
          },
          `${t(lang, 'tabIssues')} (${openCount})`,
        ),
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            className: `cc-side-tab ${s.ui.sideTab === 'rules' ? 'active' : ''}`,
            dataset: { testid: 'tab-rules' },
            onClick: () => {
              s.ui.sideTab = 'rules';
              this.render();
            },
          },
          t(lang, 'tabRules'),
        ),
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            className: `cc-side-tab ${s.ui.sideTab === 'ai' ? 'active' : ''}`,
            dataset: { testid: 'tab-ai' },
            onClick: () => {
              s.ui.sideTab = 'ai';
              this.render();
            },
          },
          t(lang, 'tabAi'),
        ),
      ),
      h(
        'div',
        { className: 'cc-side-body' },
        s.ui.sideTab === 'issues'
          ? this.renderIssuesPanel(lang, errorCount, warnCount)
          : s.ui.sideTab === 'rules'
            ? this.renderRulesGlossaryPanel(lang)
            : this.renderAiPanel(lang),
      ),
    );
  }

  private renderIssuesPanel(lang: 'en' | 'zh-CN', errorCount: number, warnCount: number): HTMLElement {
    const s = this.store;
    const filtered = s.getFilteredIssues();

    return h(
      'div',
      { style: 'display:flex;flex-direction:column;gap:8px;' },
      h(
        'div',
        { className: 'cc-qa-controls' },
        h(
          'div',
          { className: 'cc-qa-nav' },
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary',
              style: 'flex:1;',
              dataset: { testid: 'btn-next-issue' },
              disabled: filtered.length === 0,
              onClick: () => s.stepIssue(1),
            },
            `${t(lang, 'nextIssue')} (${filtered.length})`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn',
              disabled: filtered.length === 0,
              onClick: () => s.stepIssue(-1),
            },
            t(lang, 'prevIssue'),
          ),
        ),
        h(
          'div',
          { className: 'cc-qa-filters' },
          h(
            'select',
            {
              className: 'cc-select',
              value: s.ui.issueSeverityFilter,
              onChange: (e: Event) => {
                s.ui.issueSeverityFilter = (e.target as HTMLSelectElement).value as 'all' | 'error' | 'warning';
                this.render();
              },
            },
            h('option', { value: 'all' }, `${t(lang, 'allSeverities')} (${errorCount + warnCount})`),
            h('option', { value: 'error' }, `${t(lang, 'errorsOnly')} (${errorCount})`),
            h('option', { value: 'warning' }, `${t(lang, 'warningsOnly')} (${warnCount})`),
          ),
          h(
            'select',
            {
              className: 'cc-select',
              value: s.ui.issueTrackFilter,
              onChange: (e: Event) => {
                s.ui.issueTrackFilter = (e.target as HTMLSelectElement).value as 'all' | TrackId | 'pair';
                this.render();
              },
            },
            h('option', { value: 'all' }, t(lang, 'allTracks')),
            h('option', { value: 'source' }, t(lang, 'sourceTrack')),
            h('option', { value: 'target' }, t(lang, 'targetTrack')),
            h('option', { value: 'pair' }, t(lang, 'pairTrack')),
          ),
        ),
        h(
          'label',
          { style: 'display:flex;align-items:center;gap:6px;font-size:11px;color:var(--ink-secondary);' },
          h('input', {
            type: 'checkbox',
            checked: s.ui.showIgnoredIssues,
            onChange: (e: Event) => {
              s.ui.showIgnoredIssues = (e.target as HTMLInputElement).checked;
              this.render();
            },
          }),
          lang === 'zh-CN'
            ? `显示已忽略项 (${s.data.ignoredIssues.length})`
            : `Show ignored (${s.data.ignoredIssues.length})`,
        ),
      ),
      filtered.length === 0
        ? s.data.sourceCues.length === 0 && s.data.targetCues.length === 0
          ? h(
              'div',
              { className: 'cc-badge', dataset: { testid: 'qa-empty-hint' }, style: 'white-space:normal;padding:10px;' },
              lang === 'zh-CN'
                ? '导入字幕轨或载入示例后，此处将自动显示实时质量检查结果。'
                : 'Import subtitle tracks or load the sample to start real-time quality checks.',
            )
          : h(
              'div',
              { className: 'cc-badge ok', dataset: { testid: 'qa-zero-issues' }, style: 'white-space:normal;padding:10px;' },
              t(lang, 'zeroIssues'),
            )
        : h(
            'div',
            { style: 'display:flex;flex-direction:column;gap:6px;', dataset: { testid: 'qa-issue-list' } },
            ...filtered.map((iss) =>
              h(
                'div',
                {
                  className: `cc-issue-item ${iss.severity} ${iss.id === s.ui.activeIssueId ? 'active' : ''} ${iss.ignored ? 'ignored' : ''}`,
                  dataset: { testid: `qa-issue-${iss.type}` },
                  onClick: () => {
                    const trk: TrackId = iss.track === 'source' ? 'source' : 'target';
                    s.jumpToCue(trk, iss.cueId, iss.id);
                    s.ui.mobileDrawerOpen = false;
                  },
                },
                h(
                  'div',
                  { className: 'cc-issue-top' },
                  h(
                    'span',
                    { className: `cc-badge ${iss.severity === 'error' ? 'error' : iss.severity === 'warning' ? 'warn' : 'accent'}` },
                    `${iss.track.toUpperCase()} #${iss.cueNumber} · ${iss.type}`,
                  ),
                  h('span', { className: 'mono', style: 'color:var(--ink-muted);' }, formatTimestamp(iss.startMs, 'vtt')),
                ),
                h('div', { className: 'cc-issue-msg' }, iss.message),
                h('div', { className: 'cc-issue-meta mono' }, `${iss.measured} (limit ${iss.threshold})`),
                h('div', { className: 'cc-issue-meta' }, iss.suggestion),
                h(
                  'div',
                  { className: 'cc-issue-foot' },
                  iss.ignored
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn-xs',
                          onClick: (e: Event) => {
                            e.stopPropagation();
                            s.restoreIgnoredIssue(iss.signature);
                          },
                        },
                        t(lang, 'unignoreIssue'),
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn-xs',
                          onClick: (e: Event) => {
                            e.stopPropagation();
                            const reason = window.prompt('Ignore reason (optional):', 'Dual speaker / intentional') ?? '';
                            s.ignoreIssue(iss.signature, reason, iss.track === 'pair' ? 'pair' : 'cue');
                          },
                        },
                        t(lang, 'ignoreIssue'),
                      ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-xs btn-soft',
                      onClick: (e: Event) => {
                        e.stopPropagation();
                        const trk: TrackId = iss.track === 'source' ? 'source' : 'target';
                        s.jumpToCue(trk, iss.cueId, iss.id);
                        s.ui.mobileDrawerOpen = false;
                      },
                    },
                    t(lang, 'fixJump'),
                  ),
                ),
              ),
            ),
          ),
    );
  }

  private renderRulesGlossaryPanel(lang: 'en' | 'zh-CN'): HTMLElement {
    const s = this.store;
    const th = s.data.thresholds;

    let newSrcTerm = '';
    let newTgtTerm = '';
    let newAliases = '';
    let newCase = false;
    let newProtected = true;

    const numRow = (label: string, testid: string, val: number, step: string, onChange: (v: number) => void) => [
      h('label', null, label),
      h('input', {
        type: 'number',
        className: 'cc-input mono',
        dataset: { testid },
        value: String(val),
        step,
        onChange: (e: Event) => {
          const n = Number((e.target as HTMLInputElement).value);
          if (Number.isFinite(n) && n > 0) onChange(n);
        },
      }),
    ];

    return h(
      'div',
      { style: 'display:flex;flex-direction:column;gap:10px;' },
      h(
        'div',
        { className: 'cc-panel-section' },
        h('h4', null, lang === 'zh-CN' ? '质检阈值（实时生效）' : 'QA Thresholds (Live)'),
        h(
          'div',
          { className: 'cc-field-grid' },
          ...numRow(
            lang === 'zh-CN' ? '原文单行上限 (字素)' : 'Source max chars / line',
            'thresh-source-chars',
            th.sourceMaxCharsPerLine,
            '1',
            (v) => s.updateThresholds({ sourceMaxCharsPerLine: v }),
          ),
          ...numRow(
            lang === 'zh-CN' ? '译文单行上限 (字素)' : 'Target max chars / line',
            'thresh-target-chars',
            th.targetMaxCharsPerLine,
            '1',
            (v) => s.updateThresholds({ targetMaxCharsPerLine: v }),
          ),
          ...numRow(
            lang === 'zh-CN' ? '原文 CPS 上限' : 'Source max CPS',
            'thresh-source-cps',
            th.sourceMaxCps,
            '1',
            (v) => s.updateThresholds({ sourceMaxCps: v }),
          ),
          ...numRow(
            lang === 'zh-CN' ? '译文 CPS 上限' : 'Target max CPS',
            'thresh-target-cps',
            th.targetMaxCps,
            '1',
            (v) => s.updateThresholds({ targetMaxCps: v }),
          ),
          ...numRow(
            lang === 'zh-CN' ? '自动匹配交集阈值' : 'Match overlap ratio',
            'thresh-match-ratio',
            th.matchOverlapThreshold,
            '0.05',
            (v) => s.updateThresholds({ matchOverlapThreshold: Math.min(1, Math.max(0.05, v)) }),
          ),
        ),
      ),
      h(
        'div',
        { className: 'cc-panel-section' },
        h(
          'div',
          { style: 'display:flex;align-items:center;justify-content:space-between;' },
          h('h4', null, lang === 'zh-CN' ? `术语表 (${s.data.glossary.length})` : `Glossary (${s.data.glossary.length})`),
          h(
            'div',
            { style: 'display:flex;gap:4px;' },
            h('button', { type: 'button', className: 'btn btn-xs', onClick: () => this.glossaryFileInput.click() }, 'Import'),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-xs',
                disabled: s.data.glossary.length === 0,
                onClick: () =>
                  triggerBlobDownload('cuecheck-glossary.json', JSON.stringify(s.data.glossary, null, 2), 'application/json'),
              },
              'Export',
            ),
          ),
        ),
        h('input', {
          type: 'text',
          className: 'cc-input',
          placeholder: lang === 'zh-CN' ? '原文术语（如 Anna OS）' : 'Source term (e.g. Anna OS)',
          onInput: (e: Event) => (newSrcTerm = (e.target as HTMLInputElement).value),
        }),
        h('input', {
          type: 'text',
          className: 'cc-input',
          placeholder: lang === 'zh-CN' ? '规范译法（如 Anna OS）' : 'Required target term',
          onInput: (e: Event) => (newTgtTerm = (e.target as HTMLInputElement).value),
        }),
        h('input', {
          type: 'text',
          className: 'cc-input',
          placeholder: lang === 'zh-CN' ? '别名（逗号分隔，可选）' : 'Aliases (comma-separated, optional)',
          onInput: (e: Event) => (newAliases = (e.target as HTMLInputElement).value),
        }),
        h(
          'div',
          { style: 'display:flex;gap:10px;font-size:11px;' },
          h(
            'label',
            { style: 'display:flex;align-items:center;gap:4px;' },
            h('input', { type: 'checkbox', onChange: (e: Event) => (newCase = (e.target as HTMLInputElement).checked) }),
            'Case-sensitive',
          ),
          h(
            'label',
            { style: 'display:flex;align-items:center;gap:4px;' },
            h('input', {
              type: 'checkbox',
              checked: true,
              onChange: (e: Event) => (newProtected = (e.target as HTMLInputElement).checked),
            }),
            'Protect in AI',
          ),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-xs',
            onClick: () => {
              if (!newSrcTerm.trim() || !newTgtTerm.trim()) {
                s.notify('warning', 'Enter both source term and target term.');
                return;
              }
              s.addGlossaryEntry({
                sourceTerm: newSrcTerm.trim(),
                targetTerm: newTgtTerm.trim(),
                aliases: newAliases
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean),
                caseSensitive: newCase,
                protected: newProtected,
              });
            },
          },
          lang === 'zh-CN' ? '+ 添加术语规则' : '+ Add Glossary Term',
        ),
        ...s.data.glossary.map((g) =>
          h(
            'div',
            { className: 'cc-glossary-row' },
            h('span', null, `${g.sourceTerm} → ${g.targetTerm}${g.protected ? ' 🔒' : ''}`),
            h('button', { type: 'button', className: 'btn btn-xs', onClick: () => s.removeGlossaryEntry(g.id) }, '×'),
          ),
        ),
      ),
    );
  }

  private renderAiPanel(lang: 'en' | 'zh-CN'): HTMLElement {
    const s = this.store;
    const selectedCount = s.ui.selectedTargetCueIds.size;

    return h(
      'div',
      { style: 'display:flex;flex-direction:column;gap:10px;', dataset: { testid: 'ai-panel' } },
      h(
        'div',
        { className: `cc-badge ${s.bridge.canInvokeAi() ? 'accent' : ''}`, style: 'white-space:normal;' },
        s.bridge.aiDisabledByFlag
          ? t(lang, 'aiDisabledBadge')
          : s.bridge.canInvokeAi()
            ? t(lang, 'aiReadyBadge')
            : t(lang, 'aiOfflineBadge'),
      ),
      h(
        'div',
        { className: 'cc-panel-section' },
        h('div', { className: 'cc-issue-meta' }, t(lang, 'aiSelectHint')),
        h('div', { className: 'cc-badge mono', dataset: { testid: 'ai-selected-count' } }, `Selected target cues: ${selectedCount}`),
        h(
          'select',
          {
            className: 'cc-select',
            dataset: { testid: 'ai-mode-select' },
            value: s.ui.aiMode,
            onChange: (e: Event) => {
              s.ui.aiMode = (e.target as HTMLSelectElement).value as AiAssistMode;
              this.render();
            },
          },
          h('option', { value: 'shorten' }, t(lang, 'aiModeShorten')),
          h('option', { value: 'polish' }, t(lang, 'aiModePolish')),
          h('option', { value: 'consistency' }, t(lang, 'aiModeConsistency')),
        ),
        h(
          'label',
          { style: 'display:flex;align-items:center;gap:6px;font-size:12px;' },
          h('input', {
            type: 'checkbox',
            dataset: { testid: 'ai-include-context' },
            checked: s.ui.aiIncludeContext,
            onChange: (e: Event) => {
              s.ui.aiIncludeContext = (e.target as HTMLInputElement).checked;
              this.render();
            },
          }),
          t(lang, 'aiIncludeContext'),
        ),
        s.ui.aiRunning
          ? h(
              'div',
              { style: 'display:flex;align-items:center;justify-content:space-between;gap:6px;' },
              h('span', { className: 'cc-badge accent', dataset: { testid: 'ai-elapsed-indicator' } }, s.ui.aiStatusMessage || 'Running…'),
              h('button', { type: 'button', className: 'btn btn-xs btn-danger', onClick: () => s.cancelRunningAi() }, t(lang, 'aiCancel')),
            )
          : h(
              'button',
              {
                type: 'button',
                className: 'btn btn-primary',
                dataset: { testid: 'btn-ai-preview' },
                disabled: selectedCount === 0,
                onClick: () => s.prepareAiPreview(),
              },
              t(lang, 'aiPreviewBtn'),
            ),
        s.ui.aiLastError
          ? h('div', { className: 'cc-badge error', dataset: { testid: 'ai-error-box' }, style: 'white-space:normal;' }, s.ui.aiLastError)
          : null,
      ),
      s.ui.aiProposals.length > 0
        ? h(
            'div',
            { style: 'display:flex;flex-direction:column;gap:8px;', dataset: { testid: 'ai-proposals-list' } },
            ...s.ui.aiProposals.map((p) =>
              h(
                'div',
                { className: `cc-diff-card ${p.valid ? '' : 'blocked'}`, dataset: { testid: `ai-proposal-${p.id}` } },
                h(
                  'div',
                  { className: 'cc-issue-top' },
                  h('span', { className: `cc-badge mono ${p.valid ? 'ok' : 'error'}` }, `${p.id} · ${p.valid ? p.status : 'BLOCKED'}`),
                  p.needsReview ? h('span', { className: 'cc-badge warn' }, 'Needs review') : null,
                ),
                h('div', { className: 'cc-diff-old' }, p.originalTranslation),
                h('div', { className: 'cc-diff-new' }, p.candidate),
                h('div', { className: 'cc-issue-meta' }, p.reason),
                p.rejectedReasons.length > 0
                  ? h('div', { className: 'cc-badge error', style: 'white-space:normal;' }, p.rejectedReasons.join(' | '))
                  : null,
                p.valid && p.status === 'pending'
                  ? h(
                      'div',
                      { style: 'display:flex;gap:6px;' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn-primary btn-xs',
                          dataset: { testid: `ai-accept-${p.id}` },
                          onClick: () => s.acceptAiProposal(p.id),
                        },
                        t(lang, 'aiAccept'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn-xs',
                          dataset: { testid: `ai-reject-${p.id}` },
                          onClick: () => s.rejectAiProposal(p.id),
                        },
                        t(lang, 'aiReject'),
                      ),
                    )
                  : null,
              ),
            ),
          )
        : null,
    );
  }

  private renderStatusBar(lang: 'en' | 'zh-CN', openCount: number): HTMLElement {
    const s = this.store;
    return h(
      'footer',
      { className: 'cc-statusbar' },
      h(
        'div',
        { className: 'cc-status-group' },
        h('span', null, s.bridge.connected ? t(lang, 'storageScopeAnna') : t(lang, 'storageScopeLocal')),
        s.ui.lastSavedAt ? h('span', { className: 'mono' }, `Saved ${s.ui.lastSavedAt.slice(11, 19)} UTC`) : null,
      ),
      h(
        'div',
        { className: 'cc-status-group' },
        h('span', { className: 'mono', dataset: { testid: 'llm-request-counter' } }, `AI Calls: ${s.bridge.requestCount}`),
        h('span', { className: 'mono' }, `Open QA: ${openCount}`),
      ),
    );
  }

  private renderMobileBar(lang: 'en' | 'zh-CN', openCount: number): HTMLElement {
    const s = this.store;
    return h(
      'div',
      { className: 'cc-mobile-bar' },
      h(
        'button',
        {
          type: 'button',
          className: 'btn',
          dataset: { testid: 'mobile-toggle-qa' },
          onClick: () => {
            s.ui.mobileDrawerOpen = !s.ui.mobileDrawerOpen;
            this.render();
          },
        },
        `${t(lang, 'tabIssues')} (${openCount})`,
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft',
          disabled: s.getFilteredIssues().length === 0,
          onClick: () => s.stepIssue(1),
        },
        t(lang, 'nextIssue'),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          onClick: () => {
            s.ui.modal = 'export';
            s.clearToast();
          },
        },
        t(lang, 'exportBtn'),
      ),
    );
  }

  private getSearchMatchedRowIndices(): number[] {
    const q = this.store.ui.searchQuery.trim().toLowerCase();
    if (!q) return [];
    const out: number[] = [];
    this.store.rows.forEach((r, idx) => {
      const hit =
        (r.sourceCue?.text.toLowerCase().includes(q) ?? false) ||
        (r.targetCue?.text.toLowerCase().includes(q) ?? false) ||
        (r.sourceCue ? formatTimestamp(r.sourceCue.startMs, 'vtt').includes(q) : false) ||
        (r.targetCue ? formatTimestamp(r.targetCue.startMs, 'vtt').includes(q) : false);
      if (hit) out.push(idx);
    });
    return out;
  }
}
