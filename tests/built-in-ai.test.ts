import { afterEach, describe, expect, it } from 'vitest';
import {
  downloadBuiltInAiModel,
  extractMissingFieldsWithBuiltInAi,
  probeBuiltInAiAvailability
} from '../core/built-in-ai';
import type { FieldDef } from '../shared/types';

describe('core/built-in-ai', () => {
  const g = globalThis as unknown as { LanguageModel?: unknown };
  const original = g.LanguageModel;

  afterEach(() => {
    if (original === undefined) {
      delete g.LanguageModel;
    } else {
      g.LanguageModel = original;
    }
  });

  it('reports unavailable cleanly when LanguageModel API is absent (Firefox / non-Chrome)', async () => {
    delete g.LanguageModel;
    expect(await probeBuiltInAiAvailability()).toBe('unavailable');
    const fields: FieldDef[] = [{ id: 'sku', name: 'SKU', kind: 'text', selector: '.sku' }];
    expect(await extractMissingFieldsWithBuiltInAi('SKU: X-99', fields, 'https://example.com')).toEqual({});
  });

  it('recognizes downloadable / after-download states and reports download progress', async () => {
    let currentState = 'after-download';
    let destroyed = false;
    let sawAvailabilityOutputs = false;
    let sawCreateOutputs = false;
    g.LanguageModel = {
      availability: async (opts?: { expectedOutputs?: Array<{ type: string; languages?: string[] }> }) => {
        sawAvailabilityOutputs = Boolean(opts?.expectedOutputs?.[0]?.languages?.includes('en'));
        return currentState;
      },
      create: async (opts?: {
        expectedOutputs?: Array<{ type: string; languages?: string[] }>;
        monitor?: (m: EventTarget) => void;
      }) => {
        sawCreateOutputs = Boolean(opts?.expectedOutputs?.[0]?.languages?.includes('en'));
        const monitor = new EventTarget();
        opts?.monitor?.(monitor);
        monitor.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded: 0.25, total: 1 }));
        monitor.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded: 0.75, total: 1 }));
        currentState = 'available';
        return {
          prompt: async () => '{}',
          destroy: () => {
            destroyed = true;
          }
        };
      }
    };

    expect(await probeBuiltInAiAvailability()).toBe('downloadable');
    expect(sawAvailabilityOutputs).toBe(true);
    const progressEvents: number[] = [];
    const finalStatus = await downloadBuiltInAiModel((pct) => progressEvents.push(pct));
    expect(sawCreateOutputs).toBe(true);
    expect(progressEvents).toEqual([25, 75, 100]);
    expect(finalStatus).toBe('available');
    expect(destroyed).toBe(true);
  });

  it('extracts missing fields via structured JSON schema when Chrome LanguageModel is available', async () => {
    let destroyed = false;
    let sawCreateOutputs = false;
    g.LanguageModel = {
      availability: async () => 'available',
      create: async (opts?: { expectedOutputs?: Array<{ type: string; languages?: string[] }> }) => {
        sawCreateOutputs = Boolean(opts?.expectedOutputs?.[0]?.languages?.includes('en'));
        return {
          prompt: async (_text: string, promptOpts?: { responseConstraint?: unknown }) => {
            expect(promptOpts?.responseConstraint).toBeDefined();
            return JSON.stringify({ sku: 'NANO-42', brand: 'EdgeCraft' });
          },
          destroy: () => {
            destroyed = true;
          }
        };
      }
    };

    expect(await probeBuiltInAiAvailability()).toBe('available');
    const fields: FieldDef[] = [
      { id: 'sku', name: 'SKU', kind: 'text', selector: '.sku' },
      { id: 'brand', name: 'Brand', kind: 'text', selector: '.brand' }
    ];
    const result = await extractMissingFieldsWithBuiltInAi(
      'Manufactured by EdgeCraft. Model SKU: NANO-42.',
      fields,
      'https://example.com/p/1'
    );
    expect(sawCreateOutputs).toBe(true);
    expect(result).toEqual({ sku: 'NANO-42', brand: 'EdgeCraft' });
    expect(destroyed).toBe(true);
  });
});
