import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { buildDefaultMatchRule, findMatchingRecipes } from '../../../core/recipes/matcher';
import { parseRecipesJson, serializeRecipesEnvelope } from '../../../core/recipes/schema';
import type {
  ElementDna,
  FieldDef,
  RecipeMatchRule,
  SelectionPreview,
  SiteRecipe,
  TargetTab
} from '../../../shared/types';
import { downloadBlob } from '../../../storage/export';
import { deleteRecipe, getAllRecipes, putRecipe, putRecipes } from '../../../storage/recipes-db';
import { nowIso, type AdvancedSettings } from '../engine/types';

interface UseRecipesArgs {
  activeTab: TargetTab | null;
  currentPreviewRef: React.MutableRefObject<SelectionPreview | null>;
  draftFieldsRef: React.MutableRefObject<FieldDef[]>;
  detailFieldsRef: React.MutableRefObject<FieldDef[]>;
  settingsRef: React.MutableRefObject<AdvancedSettings>;
  nextDnaRef: React.MutableRefObject<ElementDna | undefined>;
  onApplyRecipeToWorkspace: (recipe: SiteRecipe) => Promise<void>;
  setRunMessage: (value: string | ((tr: TFunction) => string)) => void;
}

export function useRecipes({
  activeTab,
  currentPreviewRef,
  draftFieldsRef,
  detailFieldsRef,
  settingsRef,
  nextDnaRef,
  onApplyRecipeToWorkspace,
  setRunMessage
}: UseRecipesArgs) {
  const [recipes, setRecipes] = useState<SiteRecipe[]>([]);
  const [appliedRecipeId, setAppliedRecipeId] = useState<string | null>(null);
  const [dismissedBannerUrl, setDismissedBannerUrl] = useState<string | null>(null);

  const refreshRecipes = useCallback(async () => {
    try {
      const loaded = await getAllRecipes();
      setRecipes(loaded);
    } catch {
      // ignore IndexedDB read errors during init
    }
  }, []);

  useEffect(() => {
    void refreshRecipes();
  }, [refreshRecipes]);

  const activeUrl = activeTab?.url ?? '';

  const matchingRecipes = useMemo(() => {
    if (!activeUrl || recipes.length === 0) return [];
    return findMatchingRecipes(recipes, activeUrl);
  }, [activeUrl, recipes]);

  const suggestedRecipe = useMemo(() => {
    if (!activeUrl || matchingRecipes.length === 0) return null;
    if (dismissedBannerUrl === activeUrl) return null;
    const best = matchingRecipes[0].recipe;
    if (appliedRecipeId === best.id) return null;
    return best;
  }, [activeUrl, appliedRecipeId, dismissedBannerUrl, matchingRecipes]);

  // Reset applied/dismissed banner state when navigating to a different URL
  useEffect(() => {
    setAppliedRecipeId(null);
  }, [activeUrl]);

  const dismissSuggestedRecipe = useCallback(() => {
    if (activeUrl) setDismissedBannerUrl(activeUrl);
  }, [activeUrl]);

  const saveCurrentAsRecipe = useCallback(
    async (customName?: string, customMatch?: RecipeMatchRule, existingId?: string): Promise<SiteRecipe | null> => {
      const preview = currentPreviewRef.current;
      const fields = draftFieldsRef.current;
      if (!preview || fields.length === 0) {
        setRunMessage((tr) => tr('recipes.selectTableFirst'));
        return null;
      }

      const settings = settingsRef.current;
      const sampleUrl = preview.pageUrl || activeUrl || 'https://example.com';
      const defaultMatch = buildDefaultMatchRule(sampleUrl);
      const match = customMatch ?? defaultMatch;
      const ts = nowIso();
      const existing = existingId ? recipes.find((r) => r.id === existingId) : undefined;
      const name =
        customName?.trim() ||
        existing?.name ||
        preview.pageTitle?.trim() ||
        match.hostname;

      const recipe: SiteRecipe = {
        id: existing?.id ?? crypto.randomUUID(),
        schemaVersion: 1,
        name: name.slice(0, 160),
        createdAt: existing?.createdAt ?? ts,
        updatedAt: ts,
        match,
        sampleUrl,
        mode: settings.mode,
        scrapeMode: settings.scrapeMode,
        itemSelector: preview.itemSelector,
        itemDna: preview.itemDna,
        fields: fields.map((f) => ({ ...f })),
        dedupeKeyFieldId: settings.dedupeKeyFieldId || null,
        nextSelector: settings.nextSelector.trim() || undefined,
        nextDna: nextDnaRef.current,
        virtualScroll: settings.virtualScroll || undefined,
        preExtractActions:
          settings.preExtractActions && settings.preExtractActions.length > 0
            ? settings.preExtractActions.map((a) => ({ ...a }))
            : undefined,
        urlTemplate: settings.urlTemplate.trim() || undefined,
        detail:
          settings.scrapeMode === 'details' && detailFieldsRef.current.length > 0
            ? {
                enabled: true,
                urlFieldId: settings.detailUrlFieldId,
                fields: detailFieldsRef.current.map((f) => ({ ...f })),
                sampleCount: settings.detailSampleCount
              }
            : undefined,
        config: {
          delayMs: settings.delayMs,
          jitterMs: settings.jitterMs,
          timeoutMs: settings.timeoutMs,
          maxRetries: settings.maxRetries,
          maxPages: settings.maxPages,
          concurrency: settings.concurrency
        }
      };

      await putRecipe(recipe);
      await refreshRecipes();
      setAppliedRecipeId(recipe.id);
      setRunMessage((tr) => tr('recipes.savedMessage', { name: recipe.name }));
      return recipe;
    },
    [
      activeUrl,
      currentPreviewRef,
      detailFieldsRef,
      draftFieldsRef,
      nextDnaRef,
      recipes,
      refreshRecipes,
      setRunMessage,
      settingsRef
    ]
  );

  const applyRecipe = useCallback(
    async (recipe: SiteRecipe) => {
      await onApplyRecipeToWorkspace(recipe);
      setAppliedRecipeId(recipe.id);
      setRunMessage((tr) => tr('recipes.appliedMessage', { name: recipe.name }));
    },
    [onApplyRecipeToWorkspace, setRunMessage]
  );

  const removeRecipe = useCallback(
    async (recipe: SiteRecipe) => {
      await deleteRecipe(recipe.id);
      if (appliedRecipeId === recipe.id) setAppliedRecipeId(null);
      await refreshRecipes();
      setRunMessage((tr) => tr('recipes.deletedMessage', { name: recipe.name }));
    },
    [appliedRecipeId, refreshRecipes, setRunMessage]
  );

  const exportRecipesJson = useCallback(
    (target?: SiteRecipe) => {
      const list = target ? [target] : recipes;
      if (list.length === 0) {
        setRunMessage((tr) => tr('recipes.nothingToExport'));
        return;
      }
      const json = serializeRecipesEnvelope(list);
      const slug = target
        ? target.name.replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40) || 'recipe'
        : 'openscrape-recipes';
      downloadBlob(`${slug}.json`, new Blob([json], { type: 'application/json;charset=utf-8' }));
      setRunMessage((tr) => tr('recipes.exportedMessage', { count: list.length }));
    },
    [recipes, setRunMessage]
  );

  const importRecipesJson = useCallback(
    async (rawJson: string): Promise<{ ok: boolean; count?: number; error?: string }> => {
      const result = parseRecipesJson(rawJson);
      if (!result.ok) {
        setRunMessage((tr) => tr('recipes.importFailed', { error: result.error }));
        return { ok: false, error: result.error };
      }
      const ts = nowIso();
      const normalized = result.recipes.map((r) => ({
        ...r,
        updatedAt: r.updatedAt || ts,
        createdAt: r.createdAt || ts
      }));
      await putRecipes(normalized);
      await refreshRecipes();
      setRunMessage((tr) => tr('recipes.importedMessage', { count: normalized.length }));
      return { ok: true, count: normalized.length };
    },
    [refreshRecipes, setRunMessage]
  );

  return {
    recipes,
    matchingRecipes,
    suggestedRecipe,
    appliedRecipeId,
    refreshRecipes,
    dismissSuggestedRecipe,
    saveCurrentAsRecipe,
    applyRecipe,
    removeRecipe,
    exportRecipesJson,
    importRecipesJson
  };
}
