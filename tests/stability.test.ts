// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { waitForDomStability } from '../core/stability';

describe('waitForDomStability', () => {
  it('resolves quickly on a static page with existing content', async () => {
    const doc = new DOMParser().parseFromString(
      `<!doctype html><html><body><main><h1>Static Hospital Detail</h1><p>${'Content '.repeat(30)}</p></main></body></html>`,
      'text/html'
    );
    const result = await waitForDomStability(doc, {
      maxWaitMs: 1000,
      quietMs: 150,
      initialStaticQuietMs: 60
    });
    expect(result.settled).toBe(true);
    expect(result.mutations).toBe(0);
    expect(result.waitedMs).toBeLessThan(400);
  });

  it('waits for async SPA mutations to finish before resolving', async () => {
    const doc = new DOMParser().parseFromString(
      '<!doctype html><html><body><div id="root">Loading...</div></body></html>',
      'text/html'
    );
    const root = doc.getElementById('root')!;

    setTimeout(() => {
      const h1 = doc.createElement('h1');
      h1.textContent = 'Loaded Product';
      root.appendChild(h1);
    }, 40);

    setTimeout(() => {
      const price = doc.createElement('span');
      price.className = 'price';
      price.textContent = '$199';
      root.appendChild(price);
    }, 90);

    const result = await waitForDomStability(doc, {
      maxWaitMs: 1500,
      quietMs: 120,
      initialStaticQuietMs: 80
    });
    expect(result.settled).toBe(true);
    expect(result.mutations).toBeGreaterThanOrEqual(2);
    expect(doc.querySelector('.price')?.textContent).toBe('$199');
  });

  it('caps total wait time at maxWaitMs when mutations keep firing', async () => {
    const doc = new DOMParser().parseFromString(
      '<!doctype html><html><body><div id="ticker">0</div></body></html>',
      'text/html'
    );
    const ticker = doc.getElementById('ticker')!;
    let tick = 0;
    const interval = setInterval(() => {
      ticker.textContent = String(++tick);
    }, 30);

    try {
      const result = await waitForDomStability(doc, {
        maxWaitMs: 220,
        quietMs: 120,
        initialStaticQuietMs: 60
      });
      expect(result.settled).toBe(false);
      expect(result.mutations).toBeGreaterThan(0);
      expect(result.waitedMs).toBeGreaterThanOrEqual(180);
    } finally {
      clearInterval(interval);
    }
  });

  it('resolves immediately with readyEarly when target data is already present', async () => {
    const doc = new DOMParser().parseFromString(
      '<!doctype html><html><body><main><h1>Widget Pro</h1><span class="price">$49</span></main></body></html>',
      'text/html'
    );
    const result = await waitForDomStability(doc, {
      maxWaitMs: 2000,
      quietMs: 500,
      readySettleMs: 30,
      isReady: () => Boolean(doc.querySelector('.price')?.textContent?.trim())
    });
    expect(result.settled).toBe(true);
    expect(result.readyEarly).toBe(true);
    expect(result.mutations).toBe(0);
    expect(result.waitedMs).toBeLessThan(250);
  });

  it('exits early once isReady becomes true even while unrelated mutations keep firing', async () => {
    const doc = new DOMParser().parseFromString(
      '<!doctype html><html><body><div id="ad-ticker">0</div><main id="content"></main></body></html>',
      'text/html'
    );
    const ticker = doc.getElementById('ad-ticker')!;
    const content = doc.getElementById('content')!;
    let tick = 0;
    const interval = setInterval(() => {
      ticker.textContent = String(++tick);
    }, 20);

    setTimeout(() => {
      const price = doc.createElement('span');
      price.className = 'price';
      price.textContent = '$129';
      content.appendChild(price);
    }, 60);

    try {
      const result = await waitForDomStability(doc, {
        maxWaitMs: 1500,
        quietMs: 400,
        readySettleMs: 40,
        checkThrottleMs: 25,
        isReady: () => Boolean(doc.querySelector('.price')?.textContent?.trim())
      });
      expect(result.settled).toBe(true);
      expect(result.readyEarly).toBe(true);
      expect(doc.querySelector('.price')?.textContent).toBe('$129');
      expect(result.waitedMs).toBeLessThan(600);
    } finally {
      clearInterval(interval);
    }
  });
});

