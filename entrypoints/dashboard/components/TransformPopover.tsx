import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BuiltInAiAvailability } from '../../../core/built-in-ai';
import { PHONE_COUNTRIES } from '../../../core/phone-countries';
import {
  loadDateParser,
  loadPhoneParser,
  subscribeTransformParsersLoaded
} from '../../../core/transform-parsers';
import { applyColumnTransform, applyFieldTransforms, describeTransform } from '../../../core/transforms';
import type { AiLanguage, ColumnTransform, FieldDef, PhoneOutputFormat } from '../../../shared/types';
import { appendColumnTransform, removeColumnTransformAt } from '../hooks/useColumnTransforms';
import { PopupPanel } from './PopupPanel';

interface TransformPopoverProps {
  field: FieldDef;
  anchorEl: HTMLElement | null;
  sampleValue: string;
  baseUrl?: string;
  builtInAiAvailability?: BuiltInAiAvailability;
  isBuiltInAiDownloading?: boolean;
  builtInAiProgress?: number | null;
  aiOutputLanguage?: AiLanguage;
  onDownloadBuiltInAi?: () => void;
  onEnrichColumnWithAi?: (
    sourceFieldId: string,
    newColumnName: string,
    instruction: string,
    onProgress: (completed: number, total: number) => void,
    signal: AbortSignal
  ) => Promise<void>;
  onUpdateTransforms: (fieldId: string, transforms: ColumnTransform[]) => void;
  onSplitIntoColumns?: (
    sourceFieldId: string,
    separator: string,
    columnNames: string[],
    hideOriginal: boolean
  ) => void;
  onClose: () => void;
}

type TransformType = ColumnTransform['type'];
type PopoverTab = 'transform' | 'split-columns' | 'ai-enrich';

export const TransformPopover: React.FC<TransformPopoverProps> = ({
  field,
  anchorEl,
  sampleValue,
  baseUrl,
  builtInAiAvailability = 'unavailable',
  isBuiltInAiDownloading = false,
  builtInAiProgress = null,
  aiOutputLanguage = 'en',
  onDownloadBuiltInAi,
  onEnrichColumnWithAi,
  onUpdateTransforms,
  onSplitIntoColumns,
  onClose
}) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<PopoverTab>('transform');
  const [parserTick, setParserTick] = useState(0);

  // Transform builder state
  const [kind, setKind] = useState<TransformType>('trim');
  const [pattern, setPattern] = useState('');
  const [replacement, setReplacement] = useState('');
  const [group, setGroup] = useState('0');
  const [separator, setSeparator] = useState(' ');
  const [splitIndex, setSplitIndex] = useState('0');
  const [decimals, setDecimals] = useState('');
  const [prefix, setPrefix] = useState('');
  const [suffix, setSuffix] = useState('');
  const [phoneCountry, setPhoneCountry] = useState('US');
  const [phoneFormat, setPhoneFormat] = useState<PhoneOutputFormat>('e164');
  const [caseMode, setCaseMode] = useState<'lower' | 'upper' | 'title'>('title');
  const [replaceSearch, setReplaceSearch] = useState('');
  const [replaceWith, setReplaceWith] = useState('');
  const [replaceCaseSensitive, setReplaceCaseSensitive] = useState(false);

  // Split-into-columns state
  const [multiSep, setMultiSep] = useState(',');
  const [hideOriginal, setHideOriginal] = useState(false);
  const [splitNames, setSplitNames] = useState<string[]>([]);

  // AI Enrich state
  const [aiColumnName, setAiColumnName] = useState(`${field.name || field.id} (AI)`);
  const [aiInstruction, setAiInstruction] = useState('');
  const [aiRunning, setAiRunning] = useState(false);
  const [aiProgress, setAiProgress] = useState<{ completed: number; total: number } | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setAiColumnName(`${field.name || field.id} (AI)`);
    setAiError(null);
  }, [field.id, field.name]);

  useEffect(() => {
    return () => {
      aiAbortRef.current?.abort();
    };
  }, []);

  // Reset tab if user switches to a derived column that cannot be split again
  useEffect(() => {
    if (field.derivedFrom && activeTab === 'split-columns') {
      setActiveTab('transform');
    }
  }, [activeTab, field.derivedFrom]);

  useEffect(() => {
    return subscribeTransformParsersLoaded(() => setParserTick((n) => n + 1));
  }, []);

  // Preload lazy parsers when user chooses phone or date-iso
  useEffect(() => {
    if (kind === 'phone') {
      void loadPhoneParser();
    } else if (kind === 'date-iso') {
      void loadDateParser();
    }
  }, [kind]);

  const currentTransforms = field.transforms ?? [];

  const currentEvaluated = useMemo(() => {
    void parserTick;
    return applyFieldTransforms(sampleValue, currentTransforms, baseUrl);
  }, [baseUrl, currentTransforms, parserTick, sampleValue]);

  const draftTransform = useMemo<ColumnTransform | null>(() => {
    switch (kind) {
      case 'trim':
        return { type: 'trim' };
      case 'email':
        return { type: 'email' };
      case 'phone':
        return {
          type: 'phone',
          country: phoneCountry || undefined,
          format: phoneFormat
        };
      case 'regex-extract':
        return pattern
          ? {
              type: 'regex-extract',
              pattern,
              group: Math.max(0, Number.parseInt(group || '0', 10) || 0)
            }
          : null;
      case 'regex-replace':
        return pattern ? { type: 'regex-replace', pattern, replacement } : null;
      case 'split':
        return {
          type: 'split',
          separator,
          index: Number.parseInt(splitIndex || '0', 10) || 0
        };
      case 'number':
        return decimals.trim()
          ? { type: 'number', decimals: Math.max(0, Math.min(6, Number(decimals) || 0)) }
          : { type: 'number' };
      case 'date-iso':
        return { type: 'date-iso' };
      case 'resolve-url':
        return { type: 'resolve-url' };
      case 'affix':
        return { type: 'affix', prefix, suffix };
      case 'case':
        return { type: 'case', mode: caseMode };
      case 'replace':
        return replaceSearch
          ? {
              type: 'replace',
              search: replaceSearch,
              replacement: replaceWith,
              caseSensitive: replaceCaseSensitive
            }
          : null;
    }
  }, [
    caseMode,
    decimals,
    group,
    kind,
    pattern,
    phoneCountry,
    phoneFormat,
    prefix,
    replaceCaseSensitive,
    replaceSearch,
    replaceWith,
    replacement,
    separator,
    splitIndex,
    suffix
  ]);

  const liveStepPreview = useMemo(() => {
    void parserTick;
    if (!draftTransform) return currentEvaluated;
    return applyColumnTransform(currentEvaluated, draftTransform, baseUrl);
  }, [baseUrl, currentEvaluated, draftTransform, parserTick]);

  // Compute live split-column preview parts
  const detectedSplitParts = useMemo(() => {
    if (!multiSep) return [currentEvaluated || ''];
    const rawParts = (currentEvaluated || '').split(multiSep).map((p) => p.trim());
    return rawParts.length >= 2 ? rawParts.slice(0, 6) : [rawParts[0] ?? '', ''];
  }, [currentEvaluated, multiSep]);

  useEffect(() => {
    const baseName = field.name || field.id;
    setSplitNames((prev) =>
      detectedSplitParts.map((_, idx) => prev[idx] || `${baseName} ${idx + 1}`)
    );
  }, [detectedSplitParts.length, field.id, field.name]);

  const handleAdd = () => {
    if (!draftTransform) return;
    onUpdateTransforms(field.id, appendColumnTransform(field, draftTransform));
    setPattern('');
    setReplacement('');
    setReplaceSearch('');
    setReplaceWith('');
  };

  const handleCreateSplitColumns = () => {
    if (!onSplitIntoColumns || !multiSep) return;
    const finalNames = splitNames.map((n, idx) => n.trim() || `${field.name || field.id} ${idx + 1}`);
    if (finalNames.length < 2) return;
    onSplitIntoColumns(field.id, multiSep, finalNames, hideOriginal);
    onClose();
  };

  const handleRunAiEnrich = async () => {
    if (!onEnrichColumnWithAi || !aiInstruction.trim() || aiRunning) return;
    const controller = new AbortController();
    aiAbortRef.current = controller;
    setAiRunning(true);
    setAiError(null);
    setAiProgress({ completed: 0, total: 0 });
    try {
      await onEnrichColumnWithAi(
        field.id,
        aiColumnName.trim() || `${field.name || field.id} (AI)`,
        aiInstruction.trim(),
        (completed, total) => setAiProgress({ completed, total }),
        controller.signal
      );
      if (!controller.signal.aborted) {
        onClose();
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      aiAbortRef.current = null;
      setAiRunning(false);
    }
  };

  const canSplitIntoColumns = Boolean(onSplitIntoColumns && !field.derivedFrom);
  const canAiEnrich = Boolean(onEnrichColumnWithAi);

  const popoverTitle = t('grid.transforms.title', { name: field.name || field.id });

  return (
    <PopupPanel
      open={Boolean(anchorEl)}
      anchorEl={anchorEl}
      onClose={onClose}
      title={popoverTitle}
      ariaLabel={popoverTitle}
      showCloseButton
      placement="bottom-end"
      className="transform-popover"
    >

      {(canSplitIntoColumns || canAiEnrich) && (
        <div className="transform-tab-bar" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'transform'}
            className={`transform-tab-btn${activeTab === 'transform' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('transform')}
          >
            {t('grid.transforms.tabClean')}
          </button>
          {canSplitIntoColumns && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'split-columns'}
              className={`transform-tab-btn${activeTab === 'split-columns' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('split-columns')}
            >
              {t('grid.transforms.tabSplitColumns')}
            </button>
          )}
          {canAiEnrich && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'ai-enrich'}
              className={`transform-tab-btn${activeTab === 'ai-enrich' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('ai-enrich')}
            >
              {t('grid.transforms.tabAiEnrich')}
            </button>
          )}
        </div>
      )}

      {activeTab === 'transform' ? (
        <>
          {sampleValue && (
            <div className="transform-preview-box">
              <span className="muted small">{t('grid.transforms.previewLabel')}</span>
              <code className="transform-preview-value" title={liveStepPreview}>
                {liveStepPreview || '""'}
              </code>
            </div>
          )}

          {currentTransforms.length > 0 && (
            <ul className="transform-steps-list">
              {currentTransforms.map((step, idx) => (
                <li key={`${step.type}_${idx}`} className="transform-step-item">
                  <span className="input-mono small">{describeTransform(step)}</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-label={t('hero.advanced.remove')}
                    onClick={() =>
                      onUpdateTransforms(field.id, removeColumnTransformAt(field, idx))
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="transform-add-form">
            <select
              className="select"
              aria-label={t('grid.transforms.typeLabel')}
              value={kind}
              onChange={(e) => setKind(e.target.value as TransformType)}
            >
              <option value="trim">{t('grid.transforms.types.trim')}</option>
              <option value="number">{t('grid.transforms.types.number')}</option>
              <option value="email">{t('grid.transforms.types.email')}</option>
              <option value="phone">{t('grid.transforms.types.phone')}</option>
              <option value="date-iso">{t('grid.transforms.types.dateIso')}</option>
              <option value="split">{t('grid.transforms.types.split')}</option>
              <option value="regex-extract">{t('grid.transforms.types.regexExtract')}</option>
              <option value="regex-replace">{t('grid.transforms.types.regexReplace')}</option>
              <option value="resolve-url">{t('grid.transforms.types.resolveUrl')}</option>
              <option value="affix">{t('grid.transforms.types.affix')}</option>
              <option value="case">{t('grid.transforms.types.case')}</option>
              <option value="replace">{t('grid.transforms.types.replace')}</option>
            </select>

            {kind === 'phone' && (
              <div className="transform-phone-config">
                <label className="transform-sub-field">
                  <span className="muted small">{t('grid.transforms.phoneCountryLabel')}</span>
                  <select
                    className="select"
                    aria-label={t('grid.transforms.phoneCountryLabel')}
                    value={phoneCountry}
                    onChange={(e) => setPhoneCountry(e.target.value)}
                  >
                    <option value="">{t('grid.transforms.phoneCountryAuto')}</option>
                    {PHONE_COUNTRIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.name} ({c.dial})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="transform-sub-field">
                  <span className="muted small">{t('grid.transforms.phoneFormatLabel')}</span>
                  <select
                    className="select"
                    aria-label={t('grid.transforms.phoneFormatLabel')}
                    value={phoneFormat}
                    onChange={(e) => setPhoneFormat(e.target.value as PhoneOutputFormat)}
                  >
                    <option value="e164">{t('grid.transforms.phoneFormats.e164')}</option>
                    <option value="international">{t('grid.transforms.phoneFormats.international')}</option>
                    <option value="national">{t('grid.transforms.phoneFormats.national')}</option>
                  </select>
                </label>
              </div>
            )}

            {(kind === 'regex-extract' || kind === 'regex-replace') && (
              <div className="transform-inputs-row">
                <input
                  className="input input-mono"
                  placeholder={t('grid.transforms.patternPlaceholder')}
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                />
                {kind === 'regex-extract' ? (
                  <input
                    className="input"
                    type="number"
                    min={0}
                    placeholder={t('grid.transforms.groupPlaceholder')}
                    value={group}
                    onChange={(e) => setGroup(e.target.value)}
                  />
                ) : (
                  <input
                    className="input input-mono"
                    placeholder={t('grid.transforms.replacementPlaceholder')}
                    value={replacement}
                    onChange={(e) => setReplacement(e.target.value)}
                  />
                )}
              </div>
            )}

            {kind === 'split' && (
              <div className="transform-inputs-row">
                <input
                  className="input input-mono"
                  placeholder={t('grid.transforms.separatorPlaceholder')}
                  value={separator}
                  onChange={(e) => setSeparator(e.target.value)}
                />
                <input
                  className="input"
                  type="number"
                  placeholder={t('grid.transforms.indexPlaceholder')}
                  value={splitIndex}
                  onChange={(e) => setSplitIndex(e.target.value)}
                />
              </div>
            )}

            {kind === 'number' && (
              <input
                className="input"
                type="number"
                min={0}
                max={6}
                placeholder={t('grid.transforms.decimalsPlaceholder')}
                value={decimals}
                onChange={(e) => setDecimals(e.target.value)}
              />
            )}

            {kind === 'affix' && (
              <div className="transform-inputs-row">
                <input
                  className="input"
                  placeholder={t('grid.transforms.prefixPlaceholder')}
                  value={prefix}
                  onChange={(e) => setPrefix(e.target.value)}
                />
                <input
                  className="input"
                  placeholder={t('grid.transforms.suffixPlaceholder')}
                  value={suffix}
                  onChange={(e) => setSuffix(e.target.value)}
                />
              </div>
            )}

            {kind === 'case' && (
              <select
                className="select"
                aria-label={t('grid.transforms.caseModeLabel')}
                value={caseMode}
                onChange={(e) => setCaseMode(e.target.value as 'lower' | 'upper' | 'title')}
              >
                <option value="title">{t('grid.transforms.caseModes.title')}</option>
                <option value="lower">{t('grid.transforms.caseModes.lower')}</option>
                <option value="upper">{t('grid.transforms.caseModes.upper')}</option>
              </select>
            )}

            {kind === 'replace' && (
              <div className="flex flex-col gap-1.5">
                <div className="transform-inputs-row">
                  <input
                    className="input"
                    placeholder={t('grid.transforms.searchPlaceholder')}
                    value={replaceSearch}
                    onChange={(e) => setReplaceSearch(e.target.value)}
                  />
                  <input
                    className="input"
                    placeholder={t('grid.transforms.replacementPlaceholder')}
                    value={replaceWith}
                    onChange={(e) => setReplaceWith(e.target.value)}
                  />
                </div>
                <label className="setting-check">
                  <input
                    type="checkbox"
                    checked={replaceCaseSensitive}
                    onChange={(e) => setReplaceCaseSensitive(e.target.checked)}
                  />
                  <span>{t('grid.transforms.caseSensitive')}</span>
                </label>
              </div>
            )}

            <div className="row-actions">
              <button type="button" className="btn btn-sm btn-primary" onClick={handleAdd}>
                {t('grid.transforms.addStep')}
              </button>
              {currentTransforms.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => onUpdateTransforms(field.id, [])}
                >
                  {t('grid.transforms.clearAll')}
                </button>
              )}
            </div>
          </div>
        </>
      ) : activeTab === 'split-columns' ? (
        <div className="transform-add-form">
          <div className="transform-sub-field">
            <span className="muted small">{t('grid.transforms.splitDelimiterLabel')}</span>
            <div className="split-delimiter-row">
              <input
                className="input input-mono"
                value={multiSep}
                placeholder=","
                aria-label={t('grid.transforms.splitDelimiterLabel')}
                onChange={(e) => setMultiSep(e.target.value)}
              />
              <div className="split-preset-btns">
                {[
                  { label: ',', val: ',' },
                  { label: 'Space', val: ' ' },
                  { label: '-', val: '-' },
                  { label: '|', val: '|' }
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className={`btn btn-sm ${multiSep === preset.val ? 'btn-secondary' : 'btn-ghost'}`}
                    onClick={() => setMultiSep(preset.val)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="split-columns-preview">
            {detectedSplitParts.map((part, idx) => (
              <div key={idx} className="split-column-row">
                <input
                  type="text"
                  className="input"
                  value={splitNames[idx] ?? ''}
                  placeholder={`${field.name || field.id} ${idx + 1}`}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSplitNames((prev) => prev.map((n, i) => (i === idx ? val : n)));
                  }}
                />
                <code className="split-part-sample" title={part}>
                  {part || '—'}
                </code>
              </div>
            ))}
          </div>

          <label className="setting-check">
            <input
              type="checkbox"
              checked={hideOriginal}
              onChange={(e) => setHideOriginal(e.target.checked)}
            />
            <span>{t('grid.transforms.hideOriginalColumn')}</span>
          </label>

          <div className="row-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!multiSep || splitNames.length < 2}
              onClick={handleCreateSplitColumns}
            >
              {t('grid.transforms.createSplitColumns', { count: splitNames.length })}
            </button>
          </div>
        </div>
      ) : (
        <div className="transform-add-form flex flex-col gap-2.5">
          {builtInAiAvailability !== 'available' ? (
            <div className="flex flex-col gap-2 rounded-lg border border-[var(--border)] bg-[var(--panel-muted)] p-2.5 text-xs">
              <span className="text-[var(--muted)]">
                {t('settings.aiStatusPrefix')}{' '}
                <strong className="text-[var(--text)]">
                  {t(`settings.builtInAiStatus.${builtInAiAvailability}`)}
                </strong>
              </span>
              {(builtInAiAvailability === 'downloadable' || isBuiltInAiDownloading) && onDownloadBuiltInAi && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary self-start"
                  disabled={isBuiltInAiDownloading}
                  onClick={onDownloadBuiltInAi}
                >
                  {isBuiltInAiDownloading
                    ? t('settings.downloadingAiModel', { percent: builtInAiProgress ?? 0 })
                    : t('settings.downloadAiModel')}
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    {
                      key: 'summarize',
                      suffix: 'Summary',
                      prompt: 'Summarize this text in 1 concise sentence.'
                    },
                    {
                      key: 'categorize',
                      suffix: 'Category',
                      prompt: 'Classify this item into a single short 1-3 word category label.'
                    },
                    {
                      key: 'extractEntity',
                      suffix: 'Entity',
                      prompt: 'Extract the primary brand, company, or person name from this text.'
                    },
                    {
                      key: 'translate',
                      suffix: `Translated (${aiOutputLanguage.toUpperCase()})`,
                      prompt: `Translate this text accurately into language "${aiOutputLanguage}".`
                    },
                    {
                      key: 'normalize',
                      suffix: 'Normalized',
                      prompt: 'Clean and standardize this text into a neat, uniform format.'
                    }
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={aiRunning}
                    onClick={() => {
                      setAiInstruction(preset.prompt);
                      setAiColumnName(`${field.name || field.id} ${preset.suffix}`);
                    }}
                  >
                    {t(`grid.transforms.aiPresets.${preset.key}`)}
                  </button>
                ))}
              </div>

              <label className="transform-sub-field">
                <span className="muted small">{t('grid.transforms.aiNewColumnLabel')}</span>
                <input
                  type="text"
                  className="input"
                  disabled={aiRunning}
                  value={aiColumnName}
                  onChange={(e) => setAiColumnName(e.target.value)}
                />
              </label>

              <label className="transform-sub-field">
                <span className="muted small">{t('grid.transforms.aiInstructionLabel')}</span>
                <textarea
                  rows={3}
                  className="input min-h-[68px] resize-y py-1.5"
                  disabled={aiRunning}
                  placeholder={t('grid.transforms.aiInstructionPlaceholder')}
                  value={aiInstruction}
                  onChange={(e) => setAiInstruction(e.target.value)}
                />
              </label>

              {aiProgress && aiProgress.total > 0 && (
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-[var(--muted)] tabular-nums">
                    {t('grid.transforms.aiProgress', {
                      completed: aiProgress.completed,
                      total: aiProgress.total
                    })}
                  </span>
                  <div className="h-1.5 w-full overflow-hidden rounded bg-[var(--panel-muted)]">
                    <div
                      className="h-full bg-[var(--accent)] transition-all"
                      style={{ width: `${Math.round((aiProgress.completed / aiProgress.total) * 100)}%` }}
                    />
                  </div>
                </div>
              )}

              {aiError && <p className="m-0 text-xs text-[var(--danger)]">{aiError}</p>}

              <div className="row-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!aiInstruction.trim() || aiRunning}
                  onClick={() => void handleRunAiEnrich()}
                >
                  {aiRunning ? t('grid.transforms.aiRunning') : t('grid.transforms.aiRunBtn')}
                </button>
                {aiRunning && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => aiAbortRef.current?.abort()}
                  >
                    {t('settings.cancel')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </PopupPanel>
  );
};
