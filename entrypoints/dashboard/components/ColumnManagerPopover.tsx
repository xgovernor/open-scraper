import React from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldDef, FieldKind } from '../../../shared/types';
import { PopupPanel } from './PopupPanel';

interface ColumnManagerPopoverProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  fields: FieldDef[];
  isRunning: boolean;
  canPickColumn: boolean;
  onToggleHidden: (fieldId: string) => void;
  onShowAll: () => void;
  onReorder: (fieldId: string, direction: 'up' | 'down') => void;
  onUpdateField: (fieldId: string, patch: Partial<FieldDef>) => void;
  onPickColumn: () => void;
  onAddField: () => void;
  onResetColumns: () => void;
  onClose: () => void;
}

export const ColumnManagerPopover: React.FC<ColumnManagerPopoverProps> = ({
  open,
  anchorEl,
  fields,
  isRunning,
  canPickColumn,
  onToggleHidden,
  onShowAll,
  onReorder,
  onUpdateField,
  onPickColumn,
  onAddField,
  onResetColumns,
  onClose
}) => {
  const { t } = useTranslation();
  const hiddenCount = fields.filter((f) => f.hidden).length;
  const visibleCount = fields.length - hiddenCount;

  return (
    <PopupPanel
      open={open}
      anchorEl={anchorEl}
      onClose={onClose}
      title={t('grid.columnsManager.title')}
      ariaLabel={t('grid.columnsManager.title')}
      showCloseButton
      placement="bottom-start"
      className="w-[360px] max-w-[92vw]"
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 text-xs text-[var(--muted)] tabular-nums">
          <span>
            {t('grid.columnsManager.visibleSummary', { visible: visibleCount, total: fields.length })}
          </span>
          {hiddenCount > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={onShowAll}
            >
              {t('grid.columnsManager.showAll')}
            </button>
          )}
        </div>

        <ul className="max-h-[280px] overflow-y-auto flex flex-col gap-1.5 pr-0.5">
          {fields.map((field, index) => {
            const isHidden = Boolean(field.hidden);
            return (
              <li
                key={field.id}
                className={`flex flex-col gap-1.5 rounded-md border border-[var(--border)] px-2 py-1.5 ${
                  isHidden ? 'opacity-65' : ''
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={!isHidden}
                    aria-label={t('grid.columnsManager.toggleVisibilityAria', { name: field.name || field.id })}
                    onChange={() => onToggleHidden(field.id)}
                  />
                  <input
                    type="text"
                    className="input flex-1 min-w-0 !h-7 !py-0.5 !text-xs"
                    value={field.name}
                    aria-label={t('grid.headerInputAria', { name: field.name || field.id })}
                    onChange={(e) => onUpdateField(field.id, { name: e.target.value })}
                  />
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost !px-1.5"
                      disabled={index === 0}
                      title={t('grid.columnsManager.moveUp')}
                      aria-label={t('grid.columnsManager.moveUp')}
                      onClick={() => onReorder(field.id, 'up')}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost !px-1.5"
                      disabled={index === fields.length - 1}
                      title={t('grid.columnsManager.moveDown')}
                      aria-label={t('grid.columnsManager.moveDown')}
                      onClick={() => onReorder(field.id, 'down')}
                    >
                      ↓
                    </button>
                  </div>
                </div>

                {!field.derivedFrom && (
                  <div className="flex items-center gap-1.5 pl-5">
                    <select
                      className="select !h-6 !py-0 !text-[11px] w-24 shrink-0"
                      aria-label={t('hero.advanced.tableHeaders.kind')}
                      disabled={isRunning}
                      value={field.kind}
                      onChange={(e) => {
                        const kind = e.target.value as FieldKind;
                        onUpdateField(field.id, {
                          kind,
                          attribute: kind === 'link' ? 'href' : kind === 'image' ? 'src' : field.attribute
                        });
                      }}
                    >
                      <option value="text">{t('hero.advanced.fieldKinds.text')}</option>
                      <option value="link">{t('hero.advanced.fieldKinds.link')}</option>
                      <option value="image">{t('hero.advanced.fieldKinds.image')}</option>
                      <option value="attribute">{t('hero.advanced.fieldKinds.attribute')}</option>
                    </select>
                    {field.kind === 'attribute' && (
                      <input
                        type="text"
                        className="input input-mono flex-1 min-w-0 !h-6 !py-0 !text-[11px]"
                        disabled={isRunning}
                        placeholder={t('hero.advanced.attributePlaceholder')}
                        value={field.attribute ?? ''}
                        onChange={(e) => onUpdateField(field.id, { attribute: e.target.value || undefined })}
                      />
                    )}
                    {field.kind !== 'attribute' && (
                      <span
                        className="text-[11px] font-mono text-[var(--muted)] truncate flex-1"
                        title={field.selector}
                      >
                        {field.selector}
                      </span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-[var(--border)]">
          <div className="flex items-center gap-1.5">
            {canPickColumn && (
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                disabled={isRunning}
                onClick={() => {
                  onClose();
                  onPickColumn();
                }}
              >
                {t('grid.pickColumn')}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={isRunning}
              onClick={onAddField}
            >
              + {t('grid.columnsManager.addBlank')}
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={onResetColumns}
          >
            {t('grid.resetColumns')}
          </button>
        </div>
      </div>
    </PopupPanel>
  );
};
