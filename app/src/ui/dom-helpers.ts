export type Child = Node | string | number | false | null | undefined;

/**
 * Safe DOM element builder — strings always become Text nodes (subtitles are NEVER injected as HTML).
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, unknown> | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  let deferredValue: string | undefined;

  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'className') {
        node.className = String(v);
      } else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v as Record<string, string>)) {
          node.dataset[dk] = dv;
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'value' && ('value' in node)) {
        deferredValue = String(v);
      } else if (k === 'checked' && node instanceof HTMLInputElement) {
        node.checked = Boolean(v);
      } else if (k === 'disabled' && 'disabled' in node) {
        (node as HTMLButtonElement | HTMLInputElement).disabled = Boolean(v);
      } else if (v === true) {
        node.setAttribute(k, '');
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  for (const ch of children) {
    if (ch === undefined || ch === null || ch === false) continue;
    if (ch instanceof Node) node.appendChild(ch);
    else node.appendChild(document.createTextNode(String(ch)));
  }
  // Apply .value AFTER children (<option> elements) are attached so <select> never resets to option 0
  if (deferredValue !== undefined && 'value' in node) {
    (node as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value = deferredValue;
  }
  return node;
}

export function triggerBlobDownload(filename: string, content: string, mimeType = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1500);
}

export async function readFileBytes(file: File): Promise<Uint8Array> {
  const buf = await file.arrayBuffer();
  return new Uint8Array(buf);
}
