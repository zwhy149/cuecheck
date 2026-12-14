import './styles/main.css';
import { CueCheckStore } from './ui/state.js';
import { CueCheckAppView } from './ui/app-view.js';

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) return;

  const store = new CueCheckStore();
  const view = new CueCheckAppView(root, store);

  // Render immediately so standalone / offline startup is instantaneous
  view.render();

  // Connect to Anna OS runtime asynchronously (failure never blocks local editing)
  const connected = await store.bridge.connect({
    onTheme: (theme) => {
      store.ui.theme = theme;
      view.render();
    },
    onLocale: (lang) => {
      store.ui.uiLanguage = lang;
      view.render();
    },
  });

  if (connected) {
    await store.bridge.setWindowTitle('CueCheck — Bilingual Subtitle QC');
  }

  // Restore saved user project if present (never overwrite user work with built-in sample)
  const savedJson = await store.bridge.loadProjectString();
  if (savedJson) {
    try {
      store.restoreFromProjectJson(savedJson);
    } catch {
      // Ignore corrupt saved state cleanly
    }
  } else {
    view.render();
  }

  // Keyboard shortcuts that NEVER hijack input editing or IME composition
  window.addEventListener('keydown', (ev) => {
    const target = ev.target as HTMLElement | null;
    const isEditingField = Boolean(
      target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable),
    );
    if (ev.isComposing) return;

    if (!isEditingField) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y') {
        ev.preventDefault();
        store.redo();
        return;
      }
      if (ev.key === ' ' && store.video.getObjectUrl()) {
        ev.preventDefault();
        store.video.togglePlayPause();
        return;
      }
      if (ev.key === 'F8') {
        ev.preventDefault();
        store.stepIssue(ev.shiftKey ? -1 : 1);
      }
    }
  });
}

void bootstrap();
