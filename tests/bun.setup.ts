import { Window } from 'happy-dom';

// Bun's test runner doesn't apply Vitest's `@vitest-environment happy-dom`
// directive, so provide DOM globals for `bun test` runs.
const win = new Window({
  url: 'http://localhost:3000',
  settings: { handleDisabledFileLoadingAsSuccess: true }
});

const names = [
  'document',
  'DOMParser',
  'HTMLElement',
  'Element',
  'Node',
  'Text',
  'Document',
  'DocumentFragment',
  'MutationObserver',
  'CustomEvent',
  'Event',
  'KeyboardEvent',
  'MouseEvent',
  'FocusEvent',
  'InputEvent',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLSelectElement',
  'HTMLFormElement',
  'HTMLImageElement',
  'HTMLAnchorElement',
  'HTMLDivElement',
  'HTMLSpanElement',
  'NodeFilter',
  'URL',
  'URLSearchParams',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'navigator',
  'location'
];

for (const name of names) {
  const value = (win as any)[name];
  if (value !== undefined && (globalThis as any)[name] === undefined) {
    (globalThis as any)[name] = typeof value === 'function' ? value.bind(win) : value;
  }
}

(globalThis as any).window = win;
(globalThis as any).document = win.document;
(globalThis as any).DOMParser = win.DOMParser;
(globalThis as any).self = globalThis;
