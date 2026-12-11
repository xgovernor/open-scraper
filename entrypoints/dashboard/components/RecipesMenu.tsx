import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildDefaultMatchRule, describeMatchRule } from '../../../core/recipes/matcher';
import type { RecipeMatchKind, RecipeMatchRule, SiteRecipe } from '../../../shared/types';

interface RecipesMenuProps {
  recipes: SiteRecipe[];
  matchingRecipeIds: string[];
  activeUrl: string;
  activeTitle: string;
  canSave: boolean;
  isRunning: boolean;
  onRefresh: () => Promise<void>;
  onSaveRecipe: (name?: string, match?: RecipeMatchRule, existingId?: string) => Promise<SiteRecipe | null>;
  onApplyRecipe: (recipe: SiteRecipe) => Promise<void>;
  onDeleteRecipe: (recipe: SiteRecipe) => Promise<void>;
  onExportRecipes: (recipe?: SiteRecipe) => void;
  onImportRecipes: (rawJson: string) => Promise<{ ok: boolean; count?: number; error?: string }>;
}

export const RecipesMenu: React.FC<RecipesMenuProps> = ({
  recipes,
  matchingRecipeIds,
  activeUrl,
  activeTitle,
  canSave,
  isRunning,
  onRefresh,
  onSaveRecipe,
  onApplyRecipe,
  onDeleteRecipe,
  onExportRecipes,
  onImportRecipes
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [savingFormOpen, setSavingFormOpen] = useState(false);
  const [recipeName, setRecipeName] = useState('');
  const [matchKind, setMatchKind] = useState<RecipeMatchKind>('path-prefix');
  const [matchValue, setMatchValue] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const openSaveForm = () => {
    const def = buildDefaultMatchRule(activeUrl);
    setRecipeName(activeTitle?.trim() || def.hostname);
    setMatchKind(def.kind);
    setMatchValue(def.kind === 'path-prefix' ? def.pathPrefix || '/' : def.hostname);
    setSavingFormOpen(true);
    setImportError(null);
  };

  const handleSaveSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const def = buildDefaultMatchRule(activeUrl);
    const rule: RecipeMatchRule =
      matchKind === 'url-pattern'
        ? { kind: 'url-pattern', hostname: def.hostname, pattern: matchValue.trim() || `${def.hostname}/*` }
        : matchKind === 'path-prefix'
          ? { kind: 'path-prefix', hostname: def.hostname, pathPrefix: matchValue.trim() || '/' }
          : { kind: 'domain', hostname: matchValue.trim() || def.hostname };
    await onSaveRecipe(recipeName, rule);
    setSavingFormOpen(false);
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImportError(null);
    const text = await file.text();
    const res = await onImportRecipes(text);
    if (!res.ok) {
      setImportError(res.error ?? t('recipes.importInvalid'));
    }
  };

  const matchingSet = new Set(matchingRecipeIds);

  return (
    <div className="datasets-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        className="pill-icon-btn"
        aria-label={t('recipes.menuAria')}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('recipes.menuAria')}
        onClick={() => {
          setOpen((prev) => {
            const next = !prev;
            if (next) {
              setImportError(null);
              void onRefresh();
            }
            return next;
          });
        }}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
        </svg>
      </button>

      {open && (
        <div className="datasets-popover recipes-popover" role="menu" aria-label={t('recipes.title')}>
          <div className="datasets-popover-header">
            <span className="datasets-popover-title">{t('recipes.title')}</span>
            <span className="datasets-popover-count">{recipes.length}</span>
          </div>

          <div className="recipes-toolbar">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!canSave || isRunning}
              onClick={openSaveForm}
            >
              {t('recipes.saveCurrent')}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => fileInputRef.current?.click()}
            >
              {t('recipes.importJson')}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={recipes.length === 0}
              onClick={() => onExportRecipes()}
            >
              {t('recipes.exportAll')}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={(e) => void handleImportFile(e)}
            />
          </div>

          {importError && <div className="recipes-error">{importError}</div>}

          {savingFormOpen && (
            <form className="recipes-save-form" onSubmit={(e) => void handleSaveSubmit(e)}>
              <input
                type="text"
                className="input"
                placeholder={t('recipes.namePlaceholder')}
                value={recipeName}
                onChange={(e) => setRecipeName(e.target.value)}
                required
              />
              <div className="transform-inputs-row">
                <select
                  className="select"
                  value={matchKind}
                  onChange={(e) => {
                    const nextKind = e.target.value as RecipeMatchKind;
                    setMatchKind(nextKind);
                    const def = buildDefaultMatchRule(activeUrl);
                    if (nextKind === 'domain') setMatchValue(def.hostname);
                    else if (nextKind === 'path-prefix') setMatchValue(def.pathPrefix || '/');
                    else setMatchValue(`${def.hostname}${def.pathPrefix || ''}/*`);
                  }}
                >
                  <option value="path-prefix">{t('recipes.matchPathPrefix')}</option>
                  <option value="domain">{t('recipes.matchDomain')}</option>
                  <option value="url-pattern">{t('recipes.matchUrlPattern')}</option>
                </select>
                <input
                  type="text"
                  className="input input-mono"
                  value={matchValue}
                  onChange={(e) => setMatchValue(e.target.value)}
                  placeholder={matchKind === 'domain' ? 'example.com' : '/products'}
                />
              </div>
              <div className="row-actions">
                <button type="submit" className="btn btn-sm btn-primary">
                  {t('recipes.confirmSave')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setSavingFormOpen(false)}
                >
                  {t('common.cancel')}
                </button>
              </div>
            </form>
          )}

          {recipes.length === 0 ? (
            <div className="datasets-empty">{t('recipes.empty')}</div>
          ) : (
            <ul className="datasets-list">
              {recipes.map((recipe) => {
                const isMatch = matchingSet.has(recipe.id);
                const isBusy = busyId === recipe.id;
                const ruleText = describeMatchRule(recipe.match);
                return (
                  <li key={recipe.id} className={`datasets-item${isMatch ? ' is-matched' : ''}`}>
                    <button
                      type="button"
                      className="datasets-item-open-btn"
                      disabled={isRunning || isBusy}
                      title={t('recipes.applyTitle', { name: recipe.name })}
                      onClick={async () => {
                        setBusyId(recipe.id);
                        try {
                          await onApplyRecipe(recipe);
                          setOpen(false);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                    >
                      <div className="datasets-item-name">{recipe.name}</div>
                      <div className="datasets-item-meta">
                        <span className="datasets-meta-truncate">{ruleText}</span>
                        <span className="datasets-meta-sep" aria-hidden="true">·</span>
                        <span>{t('units.column', { count: recipe.fields.length })}</span>
                        {isMatch && (
                          <>
                            <span className="datasets-meta-sep" aria-hidden="true">·</span>
                            <span className="datasets-meta-match">{t('recipes.matchesSite')}</span>
                          </>
                        )}
                      </div>
                    </button>

                    <div className="datasets-item-actions">
                      <button
                        type="button"
                        className="dataset-format-btn"
                        title={t('recipes.exportOneTitle')}
                        onClick={() => onExportRecipes(recipe)}
                      >
                        JSON
                      </button>
                      <button
                        type="button"
                        className="dataset-action-btn dataset-action-btn-danger"
                        aria-label={t('recipes.deleteAria', { name: recipe.name })}
                        title={t('recipes.deleteTitle')}
                        disabled={isBusy}
                        onClick={async () => {
                          setBusyId(recipe.id);
                          try {
                            await onDeleteRecipe(recipe);
                          } finally {
                            setBusyId(null);
                          }
                        }}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
