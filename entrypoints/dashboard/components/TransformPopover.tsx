import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { applyFieldTransforms, describeTransform } from '../../../core/transforms';
import type { ColumnTransform, FieldDef } from '../../../shared/types';
import { appendColumnTransform, removeColumnTransformAt } from '../hooks/useColumnTransforms';

interface TransformPopoverProps {
  field: FieldDef;
  sampleValue: string;
  baseUrl?: string;
  onUpdateTransforms: (fieldId: string, transforms: ColumnTransform[]) => void;
  onClose: () => void;
}

type TransformType = ColumnTransform['type'];

export const TransformPopover: React.FC<TransformPopoverProps> = ({
  field,
  sampleValue,
  baseUrl,
  onUpdateTransforms,
  onClose
}) => {
  const { t } = useTranslation();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [kind, setKind] = useState<TransformType>('trim');
  const [pattern, setPattern] = useState('');
  const [replacement, setReplacement] = useState('');
  const [group, setGroup] = useState('0');
  const [separator, setSeparator] = useState(' ');
  const [splitIndex, setSplitIndex] = useState('0');
  const [decimals, setDecimals] = useState('');
  const [prefix, setPrefix] = useState('');
  const [suffix, setSuffix] = useState('');

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const currentTransforms = field.transforms ?? [];
  const transformedPreview = applyFieldTransforms(sampleValue, currentTransforms, baseUrl);

  const handleAdd = () => {
    let next: ColumnTransform;
    switch (kind) {
      case 'trim':
        next = { type: 'trim' };
        break;
      case 'regex-extract':
        if (!pattern) return;
        next = {
          type: 'regex-extract',
          pattern,
          group: Math.max(0, Number.parseInt(group || '0', 10) || 0)
        };
        break;
      case 'regex-replace':
        if (!pattern) return;
        next = { type: 'regex-replace', pattern, replacement };
        break;
      case 'split':
        next = {
          type: 'split',
          separator,
          index: Number.parseInt(splitIndex || '0', 10) || 0
        };
        break;
      case 'number':
        next = decimals.trim()
          ? { type: 'number', decimals: Math.max(0, Math.min(6, Number(decimals) || 0)) }
          : { type: 'number' };
        break;
      case 'date-iso':
        next = { type: 'date-iso' };
        break;
      case 'resolve-url':
        next = { type: 'resolve-url' };
        break;
      case 'affix':
        next = { type: 'affix', prefix, suffix };
        break;
    }
    onUpdateTransforms(field.id, appendColumnTransform(field, next));
    setPattern('');
    setReplacement('');
  };

  return (
    <div ref={popoverRef} className="transform-popover" role="dialog" aria-label={t('grid.transforms.title', { name: field.name || field.id })}>
      <div className="transform-popover-header">
        <strong>{t('grid.transforms.title', { name: field.name || field.id })}</strong>
        <button type="button" className="selection-clear-btn" onClick={onClose} aria-label={t('common.close')}>
          ×
        </button>
      </div>

      {sampleValue && (
        <div className="transform-preview-box">
          <span className="muted small">{t('grid.transforms.previewLabel')}</span>
          <code className="transform-preview-value" title={transformedPreview}>
            {transformedPreview || '""'}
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
          value={kind}
          onChange={(e) => setKind(e.target.value as TransformType)}
        >
          <option value="trim">{t('grid.transforms.types.trim')}</option>
          <option value="regex-extract">{t('grid.transforms.types.regexExtract')}</option>
          <option value="regex-replace">{t('grid.transforms.types.regexReplace')}</option>
          <option value="split">{t('grid.transforms.types.split')}</option>
          <option value="number">{t('grid.transforms.types.number')}</option>
          <option value="date-iso">{t('grid.transforms.types.dateIso')}</option>
          <option value="resolve-url">{t('grid.transforms.types.resolveUrl')}</option>
          <option value="affix">{t('grid.transforms.types.affix')}</option>
        </select>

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
    </div>
  );
};
