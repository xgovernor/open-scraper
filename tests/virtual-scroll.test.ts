// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  buildVirtualRowKey,
  detectVirtualizedContainer,
  findScrollableListContainer
} from '../core/virtual-scroll';
import type { FieldDef } from '../shared/types';

function setScrollMetrics(el: HTMLElement, clientHeight: number, scrollHeight: number): void {
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
}

describe('core/virtual-scroll', () => {
  it('ignores non-scrolling ancestors even when clientHeight > 0 and finds the real overflow container', () => {
    document.body.innerHTML = `
      <div id="real-scroller" style="overflow-y: auto; height: 300px;">
        <div id="static-wrapper" style="overflow-y: visible;">
          <article class="row">Row 1</article>
          <article class="row">Row 2</article>
        </div>
      </div>
    `;
    const scroller = document.getElementById('real-scroller')!;
    const wrapper = document.getElementById('static-wrapper')!;
    setScrollMetrics(wrapper, 300, 900);
    setScrollMetrics(scroller, 300, 900);

    const found = findScrollableListContainer(document, '.row');
    expect(found).toBe(scroller);
  });

  it('returns null when no ancestor has scrollable overflow', () => {
    document.body.innerHTML = `
      <div id="box" style="overflow-y: visible;">
        <article class="row">Row 1</article>
        <article class="row">Row 2</article>
      </div>
    `;
    const box = document.getElementById('box')!;
    setScrollMetrics(box, 300, 900);

    expect(findScrollableListContainer(document, '.row')).toBeNull();
  });

  it('detects virtualized lists via positioning, transforms, or spacer height while returning false for static lists', () => {
    document.body.innerHTML = `
      <div id="v-scroll" style="overflow-y: scroll; height: 320px;">
        <div id="v-spacer" style="position: relative; height: 1400px;">
          <div class="v-item" style="position: absolute; transform: translateY(0px);">One</div>
          <div class="v-item" style="position: absolute; transform: translateY(80px);">Two</div>
        </div>
      </div>
    `;
    const vScroll = document.getElementById('v-scroll')!;
    const vSpacer = document.getElementById('v-spacer')!;
    setScrollMetrics(vScroll, 320, 1400);
    setScrollMetrics(vSpacer, 1400, 1400);
    expect(detectVirtualizedContainer(document, '.v-item')).toBe(true);

    document.body.innerHTML = `
      <section class="plain-list">
        <article class="plain-card">Alpha</article>
        <article class="plain-card">Beta</article>
      </section>
    `;
    expect(detectVirtualizedContainer(document, '.plain-card')).toBe(false);
  });

  it('builds deterministic virtual row keys from configured fields', () => {
    const fields: FieldDef[] = [
      { id: 'title', name: 'Title', kind: 'text', selector: '.t' },
      { id: 'price', name: 'Price', kind: 'text', selector: '.p' }
    ];
    expect(buildVirtualRowKey({ title: 'Item A', price: '$10' }, fields)).toBe('title:Item A|price:$10');
  });
});
