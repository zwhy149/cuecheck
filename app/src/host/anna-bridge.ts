import type { AiRequestEnvelope, UiLanguage } from '../core/types.js';
import { CUECHECK_AI_SYSTEM_PROMPT } from '../core/ai-guard.js';

export interface AnnaRuntimeLike {
  theme?: 'light' | 'dark';
  locale?: string;
  runtimeState?: Record<string, unknown>;
  onThemeChange?: (cb: (ev: { theme: 'light' | 'dark' }) => void) => () => void;
  onLocaleChange?: (cb: (ev: { lang: string }) => void) => () => void;
  window?: {
    set_title?: (args: { title: string }) => Promise<unknown>;
  };
  storage?: {
    get?: (args: { key: string }) => Promise<unknown>;
    set?: (args: { key: string; value: unknown }) => Promise<unknown>;
  };
  llm?: {
    complete?: (args: {
      messages: Array<{ role: 'system' | 'user' | 'assistant'; content: { type: 'text'; text: string } }>;
      maxTokens: number;
      thinking?: boolean;
    }) => Promise<unknown>;
  };
}

export interface LlmCallResult {
  ok: boolean;
  rawText?: string;
  stopReason?: string;
  model?: string;
  quotaConsumed?: number;
  errorCode?: string;
  errorMessage?: string;
}

const LOCAL_STORAGE_KEY = 'cuecheck:project:v1';
const ANNA_STORAGE_KEY = 'cuecheck_project_v1';

function isLikelyAnnaHost(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.has('wid') || params.has('t') || window.parent !== window;
}

function unwrapRpcResponse(resp: unknown): { ok: true; result: any } | { ok: false; code: string; message: string } {
  if (!resp || typeof resp !== 'object') {
    return { ok: true, result: resp };
  }
  const obj = resp as Record<string, any>;
  if ('ok' in obj) {
    if (obj.ok) return { ok: true, result: obj.result };
    return {
      ok: false,
      code: String(obj.error?.code || 'rpc_error'),
      message: String(obj.error?.message || 'Host RPC error'),
    };
  }
  return { ok: true, result: obj };
}

export class AnnaHostBridge {
  public connected = false;
  public aiDisabledByFlag = false;
  public requestCount = 0;
  private anna: AnnaRuntimeLike | null = null;
  private inFlightSelectionKey: string | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      this.aiDisabledByFlag = params.get('noLlm') === '1' || params.get('no-llm') === '1';
    }
  }

  async connect(callbacks: {
    onTheme?: (theme: 'light' | 'dark') => void;
    onLocale?: (lang: UiLanguage) => void;
  }): Promise<boolean> {
    if (!isLikelyAnnaHost()) {
      this.connected = false;
      return false;
    }

    try {
      const sdkUrl = '/static/anna-apps/_sdk/latest/index.js';
      const mod = (await import(/* @vite-ignore */ sdkUrl)) as {
        AnnaAppRuntime?: { connect: () => Promise<AnnaRuntimeLike> };
      };
      if (!mod?.AnnaAppRuntime?.connect) {
        this.connected = false;
        return false;
      }

      const runtime = await Promise.race([
        mod.AnnaAppRuntime.connect(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Anna SDK connect timeout')), 3500)),
      ]);

      this.anna = runtime;
      this.connected = true;

      // Apply initial host theme/locale immediately (and URL params fallback) so first paint matches Anna OS
      const params = new URLSearchParams(window.location.search);
      const initTheme = runtime.theme || params.get('theme');
      if ((initTheme === 'light' || initTheme === 'dark') && callbacks.onTheme) {
        callbacks.onTheme(initTheme);
      }
      const initLocale = runtime.locale || params.get('lang');
      if (initLocale && callbacks.onLocale) {
        callbacks.onLocale(initLocale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en');
      }

      if (typeof runtime.onThemeChange === 'function' && callbacks.onTheme) {
        runtime.onThemeChange(({ theme }) => {
          if (theme === 'light' || theme === 'dark') callbacks.onTheme!(theme);
        });
      }
      if (typeof runtime.onLocaleChange === 'function' && callbacks.onLocale) {
        runtime.onLocaleChange(({ lang }) => {
          callbacks.onLocale!(lang?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en');
        });
      }
      return true;
    } catch {
      // Connection failure NEVER blocks local editing or exports
      this.connected = false;
      this.anna = null;
      return false;
    }
  }

  canInvokeAi(): boolean {
    return this.connected && !this.aiDisabledByFlag && Boolean(this.anna?.llm?.complete);
  }

  isBusy(): boolean {
    return this.inFlightSelectionKey !== null;
  }

  async setWindowTitle(title: string): Promise<void> {
    if (!this.connected || !this.anna?.window?.set_title) return;
    try {
      await this.anna.window.set_title({ title: title.slice(0, 110) });
    } catch {
      // Non-fatal
    }
  }

  async saveProjectString(jsonStr: string): Promise<'anna+local' | 'local'> {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, jsonStr);
    } catch {
      // Ignore storage quota issues in private browsing
    }

    // Anna runtime_state cap is 256 KB; write only if under 220 KB to avoid truncation
    if (this.connected && this.anna?.storage?.set && jsonStr.length < 220_000) {
      try {
        await this.anna.storage.set({ key: ANNA_STORAGE_KEY, value: jsonStr });
        return 'anna+local';
      } catch {
        return 'local';
      }
    }
    return 'local';
  }

  async loadProjectString(): Promise<string | null> {
    if (this.connected && this.anna?.storage?.get) {
      try {
        const res = unwrapRpcResponse(await this.anna.storage.get({ key: ANNA_STORAGE_KEY }));
        if (res.ok && typeof res.result?.value === 'string') {
          return res.result.value;
        }
      } catch {
        // Fall back to localStorage
      }
    }
    try {
      return localStorage.getItem(LOCAL_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  /**
   * Single-shot opt-in LLM completion with deduplication, timeout circuit-breaker,
   * zero automatic retries, explicit thinking:false, and strict instruction/data separation.
   */
  async completeSubtitleAssist(
    envelope: AiRequestEnvelope,
    selectionDedupeKey: string,
    signal?: AbortSignal,
    timeoutMs = 30000,
  ): Promise<LlmCallResult> {
    if (this.aiDisabledByFlag) {
      return {
        ok: false,
        errorCode: 'ai_disabled',
        errorMessage: 'AI assistance is disabled in local no-LLM mode.',
      };
    }
    if (!this.connected || !this.anna?.llm?.complete) {
      return {
        ok: false,
        errorCode: 'host_unavailable',
        errorMessage: 'Anna AI runtime is not connected. All local subtitle editing and export features remain fully available.',
      };
    }
    if (envelope.items.length === 0) {
      return {
        ok: false,
        errorCode: 'empty_selection',
        errorMessage: 'No eligible cues selected. 0 requests sent.',
      };
    }
    if (this.inFlightSelectionKey !== null) {
      return {
        ok: false,
        errorCode: 'in_flight_deduped',
        errorMessage: 'An AI request is already running. Duplicate request blocked.',
      };
    }

    this.inFlightSelectionKey = selectionDedupeKey;
    this.requestCount += 1;

    try {
      const maxTokens = Math.min(2048, Math.max(380, envelope.items.length * 140));
      const rpcPromise = this.anna.llm.complete({
        messages: [
          {
            role: 'system',
            content: { type: 'text', text: CUECHECK_AI_SYSTEM_PROMPT },
          },
          {
            role: 'user',
            content: { type: 'text', text: JSON.stringify(envelope) },
          },
        ],
        maxTokens,
        thinking: false,
      });

      const raced = await new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('REQUEST_TIMEOUT')), timeoutMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('USER_CANCELLED'));
        };
        if (signal) {
          if (signal.aborted) {
            clearTimeout(timer);
            reject(new Error('USER_CANCELLED'));
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
        }
        rpcPromise.then(
          (val) => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            resolve(val);
          },
          (err) => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });

      const unwrapped = unwrapRpcResponse(raced);
      if (!unwrapped.ok) {
        if (unwrapped.code === 'llm_disabled' || unwrapped.code === 'not_implemented') {
          return {
            ok: false,
            errorCode: unwrapped.code,
            errorMessage: 'AI model is disabled by host runtime (--no-llm). All local editing and export workflows remain 100% available at 0 Energy.',
          };
        }
        return {
          ok: false,
          errorCode: unwrapped.code,
          errorMessage: unwrapped.message,
        };
      }

      const reply = unwrapped.result;
      const text = typeof reply?.content?.text === 'string' ? reply.content.text : '';
      const stopReason = typeof reply?.stopReason === 'string' ? reply.stopReason : undefined;
      return {
        ok: true,
        rawText: text,
        stopReason,
        model: typeof reply?.model === 'string' ? reply.model : undefined,
        quotaConsumed: typeof reply?._meta?.quotaConsumed === 'number' ? reply._meta.quotaConsumed : undefined,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'REQUEST_TIMEOUT') {
        return {
          ok: false,
          errorCode: 'timeout',
          errorMessage: 'AI request timed out after 30s (no automatic retry performed). Local edits are untouched.',
        };
      }
      if (msg === 'USER_CANCELLED') {
        return {
          ok: false,
          errorCode: 'cancelled',
          errorMessage: 'Stopped waiting for AI response (note: host-side metering is not guaranteed refundable once sent).',
        };
      }
      return {
        ok: false,
        errorCode: 'network_or_host_error',
        errorMessage: `AI request failed: ${msg}. Local edits remain intact.`,
      };
    } finally {
      this.inFlightSelectionKey = null;
    }
  }
}
