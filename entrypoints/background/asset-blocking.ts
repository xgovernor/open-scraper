const ASSET_BLOCK_RULE_BASE = 100000;
const HEAVY_ASSET_RESOURCE_TYPES = ['image', 'font', 'media', 'ping'] as const;
const blockedAssetTabIds = new Set<number>();

function assetBlockRuleId(tabId: number): number {
  return ASSET_BLOCK_RULE_BASE + (Math.abs(Math.floor(tabId)) % 500000);
}

export async function setTabAssetBlocking(tabId: number, enabled: boolean): Promise<boolean> {
  const dnr = (browser as any).declarativeNetRequest;
  if (!dnr?.updateSessionRules) return false;
  const ruleId = assetBlockRuleId(tabId);
  try {
    if (enabled) {
      await dnr.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [
          {
            id: ruleId,
            priority: 100,
            action: { type: 'block' },
            condition: {
              tabIds: [tabId],
              resourceTypes: [...HEAVY_ASSET_RESOURCE_TYPES]
            }
          }
        ]
      });
      blockedAssetTabIds.add(tabId);
      return true;
    }
    await dnr.updateSessionRules({ removeRuleIds: [ruleId] });
    blockedAssetTabIds.delete(tabId);
    return false;
  } catch {
    return false;
  }
}

export async function clearAllAssetBlocking(): Promise<void> {
  const dnr = (browser as any).declarativeNetRequest;
  if (!dnr?.updateSessionRules) return;
  try {
    const ruleIds = new Set<number>();
    for (const tabId of blockedAssetTabIds) {
      ruleIds.add(assetBlockRuleId(tabId));
    }
    if (dnr.getSessionRules) {
      const existing = (await dnr.getSessionRules()) as Array<{ id: number }>;
      for (const rule of existing || []) {
        if (typeof rule.id === 'number' && rule.id >= ASSET_BLOCK_RULE_BASE) {
          ruleIds.add(rule.id);
        }
      }
    }
    if (ruleIds.size > 0) {
      await dnr.updateSessionRules({ removeRuleIds: Array.from(ruleIds) });
    }
    blockedAssetTabIds.clear();
  } catch {
    // ignore cleanup errors
  }
}
