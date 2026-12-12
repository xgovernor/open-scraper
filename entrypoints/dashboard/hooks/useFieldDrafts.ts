import { useCallback, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { sessionMatchesPreview } from '../../../core/session-state';
import type {
  ColumnTransform,
  FieldDef,
  ScrapedRow,
  SelectionPreview,
  SessionState,
  TargetTab
} from '../../../shared/types';
import { putSession } from '../../../storage/db';
import type { OpfsExportTracker } from '../engine/exporters';
import { nowIso, uid, type AdvancedSettings } from '../engine/types';
import i18nInstance from '../i18n';

interface UseFieldDraftsArgs {
  activeTabRef: React.MutableRefObject<TargetTab | null>;
  activeSessionRef: React.MutableRefObject<SessionState | null>;
  viewingSavedSessionIdRef?: React.MutableRefObject<string | null>;
  setActiveSession: React.Dispatch<React.SetStateAction<SessionState | null>>;
  settingsRef: React.MutableRefObject<AdvancedSettings>;
  setSettings: React.Dispatch<React.SetStateAction<AdvancedSettings>>;
  opfsTrackerRef: React.MutableRefObject<OpfsExportTracker>;
  setRunMessage: (value: string | ((tr: TFunction) => string)) => void;
}

export function useFieldDrafts({
  activeTabRef,
  activeSessionRef,
  viewingSavedSessionIdRef,
  setActiveSession,
  settingsRef,
  setSettings,
  opfsTrackerRef,
  setRunMessage
}: UseFieldDraftsArgs) {
  const [detectedCandidates, setDetectedCandidates] = useState<SelectionPreview[]>([]);
  const [candidateIndex, setCandidateIndex] = useState<number>(0);
  const [currentPreview, setCurrentPreview] = useState<SelectionPreview | null>(null);
  const [originalFields, setOriginalFields] = useState<FieldDef[]>([]);
  const [draftFields, setDraftFields] = useState<FieldDef[]>([]);
  const [detailFields, setDetailFields] = useState<FieldDef[]>([]);
  const [detailPreviewByUrl, setDetailPreviewByUrl] = useState<Record<string, ScrapedRow>>({});
  const [columnsRevision, setColumnsRevision] = useState<number>(0);

  const currentPreviewRef = useRef<SelectionPreview | null>(null);
  const draftFieldsRef = useRef<FieldDef[]>([]);
  const detailFieldsRef = useRef<FieldDef[]>([]);
  const detailPreviewByUrlRef = useRef<Record<string, ScrapedRow>>({});

  currentPreviewRef.current = currentPreview;
  draftFieldsRef.current = draftFields;
  detailFieldsRef.current = detailFields;
  detailPreviewByUrlRef.current = detailPreviewByUrl;

  const applyPreview = useCallback(
    (preview: SelectionPreview) => {
      const prev = currentPreviewRef.current;
      if (prev && (prev.pageUrl !== preview.pageUrl || prev.itemSelector !== preview.itemSelector)) {
        detailPreviewByUrlRef.current = {};
        setDetailPreviewByUrl({});
      }
      currentPreviewRef.current = preview;
      setCurrentPreview(preview);
      const clonedOriginal = preview.fields.map((f) => ({ ...f }));
      const clonedDraft = preview.fields.map((f) => ({ ...f }));
      setOriginalFields(clonedOriginal);
      draftFieldsRef.current = clonedDraft;
      setDraftFields(clonedDraft);
      setColumnsRevision((r) => r + 1);
      setSettings((old) => {
        const next = { ...old };
        const shouldUpdateTemplate = !old.urlTemplate.trim() || old.urlTemplate === activeTabRef.current?.url;
        if (shouldUpdateTemplate) next.urlTemplate = preview.pageUrl;
        if (!next.detailUrlFieldId) {
          const linkField =
            preview.fields.find((f) => f.kind === 'link') || preview.fields.find((f) => /url|link/i.test(f.name));
          if (linkField) next.detailUrlFieldId = linkField.id;
        }
        settingsRef.current = next;
        return next;
      });
    },
    [activeTabRef, setSettings, settingsRef]
  );

  const ensurePreviewFromSession = useCallback((session: SessionState) => {
    if (currentPreviewRef.current) return;
    const restoredPreview: SelectionPreview = {
      itemSelector: session.config.itemSelector,
      itemDna: session.config.itemDna,
      itemCount: session.totals.rowsSaved,
      fields: session.config.fields.map((f) => ({ ...f })),
      rows: [],
      pageUrl: session.currentUrl || session.config.startUrl,
      pageTitle: session.config.name,
      frameId: session.config.frameId,
      frameUrl: session.config.frameUrl,
      sourceKind: session.config.frameId && session.config.frameId > 0 ? 'iframe' : undefined
    };
    currentPreviewRef.current = restoredPreview;
    setCurrentPreview(restoredPreview);
    if (draftFieldsRef.current.length === 0 && session.config.fields.length > 0) {
      const restoredFields = session.config.fields.map((f) => ({ ...f }));
      draftFieldsRef.current = restoredFields;
      setDraftFields(restoredFields);
      setOriginalFields(restoredFields.map((f) => ({ ...f })));
    }
  }, []);

  const syncFieldsToSession = useCallback(
    (fields: FieldDef[]) => {
      const sess = activeSessionRef.current;
      const isViewingSaved = Boolean(sess && viewingSavedSessionIdRef?.current === sess.id);
      if (sess && (isViewingSaved || sessionMatchesPreview(sess, currentPreviewRef.current))) {
        const updated: SessionState = {
          ...sess,
          config: { ...sess.config, fields: fields.map((f) => ({ ...f })) },
          updatedAt: nowIso()
        };
        activeSessionRef.current = updated;
        setActiveSession(updated);
        if (isViewingSaved) {
          void putSession(updated).catch(() => {});
        }
      }
    },
    [activeSessionRef, setActiveSession, viewingSavedSessionIdRef]
  );

  const renameField = useCallback(
    (fieldId: string, name: string) => {
      setDraftFields((prev) => {
        const next = prev.map((f) => (f.id === fieldId ? { ...f, name } : f));
        draftFieldsRef.current = next;
        syncFieldsToSession(next);
        return next;
      });
    },
    [syncFieldsToSession]
  );

  const syncDetailFieldsToSession = useCallback(
    (next: FieldDef[]) => {
      const sess = activeSessionRef.current;
      const isViewingSaved = Boolean(sess && viewingSavedSessionIdRef?.current === sess.id);
      if (sess?.config.detail?.enabled) {
        const updated: SessionState = {
          ...sess,
          config: {
            ...sess.config,
            detail: { ...sess.config.detail, fields: next.map((f) => ({ ...f })) }
          },
          updatedAt: nowIso()
        };
        activeSessionRef.current = updated;
        setActiveSession(updated);
        if (isViewingSaved) {
          void putSession(updated).catch(() => {});
        }
      }
    },
    [activeSessionRef, setActiveSession, viewingSavedSessionIdRef]
  );

  const updateField = useCallback(
    (fieldId: string, patch: Partial<FieldDef>) => {
      const inDraft = draftFieldsRef.current.some((f) => f.id === fieldId);
      if (inDraft) {
        setDraftFields((prev) => {
          const next = prev.map((f) => (f.id === fieldId ? { ...f, ...patch } : f));
          draftFieldsRef.current = next;
          syncFieldsToSession(next);
          return next;
        });
      } else {
        setDetailFields((prev) => {
          if (!prev.some((f) => f.id === fieldId)) return prev;
          const next = prev.map((f) => (f.id === fieldId ? { ...f, ...patch } : f));
          detailFieldsRef.current = next;
          syncDetailFieldsToSession(next);
          return next;
        });
      }
      opfsTrackerRef.current.signature = null;
      if ('name' in patch || 'kind' in patch || 'attribute' in patch || 'hidden' in patch) {
        setColumnsRevision((r) => r + 1);
      }
    },
    [opfsTrackerRef, syncDetailFieldsToSession, syncFieldsToSession]
  );

  const toggleFieldHidden = useCallback(
    (fieldId: string) => {
      const all = [...draftFieldsRef.current, ...detailFieldsRef.current];
      const target = all.find((f) => f.id === fieldId);
      if (!target) return;
      const visibleCount = all.filter((f) => !f.hidden).length;
      if (!target.hidden && visibleCount <= 1) {
        setRunMessage((tr) => tr('messages.keepOneColumn'));
        return;
      }
      const nextHidden = !target.hidden;
      if (draftFieldsRef.current.some((f) => f.id === fieldId)) {
        setDraftFields((prev) => {
          const next = prev.map((f) => (f.id === fieldId ? { ...f, hidden: nextHidden || undefined } : f));
          draftFieldsRef.current = next;
          syncFieldsToSession(next);
          return next;
        });
      } else {
        setDetailFields((prev) => {
          const next = prev.map((f) => (f.id === fieldId ? { ...f, hidden: nextHidden || undefined } : f));
          detailFieldsRef.current = next;
          syncDetailFieldsToSession(next);
          return next;
        });
      }
      opfsTrackerRef.current.signature = null;
      setColumnsRevision((r) => r + 1);
    },
    [opfsTrackerRef, setRunMessage, syncDetailFieldsToSession, syncFieldsToSession]
  );

  const showAllFields = useCallback(() => {
    setDraftFields((prev) => {
      if (!prev.some((f) => f.hidden)) return prev;
      const next = prev.map((f) => (f.hidden ? { ...f, hidden: undefined } : f));
      draftFieldsRef.current = next;
      syncFieldsToSession(next);
      return next;
    });
    setDetailFields((prev) => {
      if (!prev.some((f) => f.hidden)) return prev;
      const next = prev.map((f) => (f.hidden ? { ...f, hidden: undefined } : f));
      detailFieldsRef.current = next;
      syncDetailFieldsToSession(next);
      return next;
    });
    opfsTrackerRef.current.signature = null;
    setColumnsRevision((r) => r + 1);
  }, [opfsTrackerRef, syncDetailFieldsToSession, syncFieldsToSession]);

  const reorderField = useCallback(
    (fieldId: string, direction: 'up' | 'down') => {
      const moveIn = (list: FieldDef[]): FieldDef[] | null => {
        const idx = list.findIndex((f) => f.id === fieldId);
        if (idx < 0) return null;
        const swapWith = direction === 'up' ? idx - 1 : idx + 1;
        if (swapWith < 0 || swapWith >= list.length) return null;
        const copy = [...list];
        const tmp = copy[idx];
        copy[idx] = copy[swapWith];
        copy[swapWith] = tmp;
        return copy;
      };
      if (draftFieldsRef.current.some((f) => f.id === fieldId)) {
        const moved = moveIn(draftFieldsRef.current);
        if (!moved) return;
        draftFieldsRef.current = moved;
        setDraftFields(moved);
        syncFieldsToSession(moved);
      } else {
        const moved = moveIn(detailFieldsRef.current);
        if (!moved) return;
        detailFieldsRef.current = moved;
        setDetailFields(moved);
        syncDetailFieldsToSession(moved);
      }
      opfsTrackerRef.current.signature = null;
      setColumnsRevision((r) => r + 1);
    },
    [opfsTrackerRef, syncDetailFieldsToSession, syncFieldsToSession]
  );

  const addPickedListField = useCallback(
    (picked: FieldDef): FieldDef => {
      const existing = draftFieldsRef.current;
      const usedIds = new Set(existing.map((f) => f.id));
      const usedNames = new Set(existing.map((f) => (f.name || '').toLowerCase()));
      let id = picked.id || uid();
      let n = 2;
      while (usedIds.has(id)) id = `${picked.id || 'col'}_${n++}`;
      let name = picked.name || i18nInstance.t('grid.defaultColumnName', { index: existing.length + 1 });
      const baseName = name;
      let m = 2;
      while (usedNames.has(name.toLowerCase())) name = `${baseName} ${m++}`;
      const finalField: FieldDef = { ...picked, id, name };
      const next = [...existing, finalField];
      draftFieldsRef.current = next;
      setDraftFields(next);
      syncFieldsToSession(next);
      opfsTrackerRef.current.signature = null;
      setColumnsRevision((r) => r + 1);
      return finalField;
    },
    [opfsTrackerRef, syncFieldsToSession]
  );

  const removeField = useCallback(
    (fieldId: string) => {
      setDraftFields((prev) => {
        if (prev.length <= 1) {
          setRunMessage((tr) => tr('messages.keepOneColumn'));
          return prev;
        }
        const next = prev.filter((f) => f.id !== fieldId);
        draftFieldsRef.current = next;
        syncFieldsToSession(next);
        return next;
      });
      setColumnsRevision((r) => r + 1);
    },
    [setRunMessage, syncFieldsToSession]
  );

  const addField = useCallback(() => {
    if (!currentPreviewRef.current) {
      setRunMessage((tr) => tr('messages.selectTableBeforeAdd'));
      return;
    }
    setDraftFields((prev) => {
      const next: FieldDef[] = [
        ...prev,
        {
          id: uid(),
          name: i18nInstance.t('grid.defaultColumnName', { index: prev.length + 1 }),
          kind: 'text',
          selector: ':scope'
        }
      ];
      draftFieldsRef.current = next;
      syncFieldsToSession(next);
      return next;
    });
    setColumnsRevision((r) => r + 1);
  }, [setRunMessage, syncFieldsToSession]);

  const resetColumns = useCallback(() => {
    if (originalFields.length === 0) return;
    const restored = originalFields.map((f) => ({ ...f }));
    draftFieldsRef.current = restored;
    setDraftFields(restored);
    syncFieldsToSession(restored);
    setColumnsRevision((r) => r + 1);
    setRunMessage((tr) => tr('messages.columnsReset'));
  }, [originalFields, setRunMessage, syncFieldsToSession]);

  const updateDetailField = useCallback((fieldId: string, patch: Partial<FieldDef>) => {
    setDetailFields((prev) => {
      const next = prev.map((f) => {
        if (f.id !== fieldId) return f;
        if ('selector' in patch && patch.selector !== f.selector) {
          const sel = (patch.selector || '').trim();
          const source: FieldDef['source'] = sel.startsWith('jsonld:')
            ? 'jsonld'
            : sel === '@article-body'
              ? 'article-body'
              : 'selector';
          return {
            ...f,
            ...patch,
            source,
            path: sel.startsWith('jsonld:') ? sel.slice('jsonld:'.length) : undefined,
            labelAnchor: undefined
          };
        }
        return { ...f, ...patch };
      });
      detailFieldsRef.current = next;
      return next;
    });
  }, []);

  const removeDetailField = useCallback((fieldId: string) => {
    setDetailFields((prev) => {
      const next = prev.filter((f) => f.id !== fieldId);
      detailFieldsRef.current = next;
      return next;
    });
    setDetailPreviewByUrl((prev) => {
      if (Object.keys(prev).length === 0) return prev;
      const next: Record<string, ScrapedRow> = {};
      for (const [url, row] of Object.entries(prev)) {
        if (!(fieldId in row)) {
          next[url] = row;
          continue;
        }
        const { [fieldId]: _removed, ...rest } = row;
        if (Object.keys(rest).length > 0) next[url] = rest;
      }
      detailPreviewByUrlRef.current = next;
      return next;
    });
  }, []);

  const addDetailField = useCallback(() => {
    setDetailFields((prev) => {
      const next: FieldDef[] = [
        ...prev,
        {
          id: `detail_${uid()}`,
          name: i18nInstance.t('grid.defaultDetailColumnName', { index: prev.length + 1 }),
          kind: 'text',
          selector: 'h1',
          source: 'selector'
        }
      ];
      detailFieldsRef.current = next;
      return next;
    });
  }, []);

  const resetDetailFields = useCallback(() => {
    detailFieldsRef.current = [];
    setDetailFields([]);
    detailPreviewByUrlRef.current = {};
    setDetailPreviewByUrl({});
  }, []);

  const updateFieldTransforms = useCallback(
    (fieldId: string, transforms: ColumnTransform[]) => {
      const clean = transforms.length > 0 ? transforms : undefined;
      let updatedList = false;
      setDraftFields((prev) => {
        if (!prev.some((f) => f.id === fieldId)) return prev;
        updatedList = true;
        const next = prev.map((f) => (f.id === fieldId ? { ...f, transforms: clean } : f));
        draftFieldsRef.current = next;
        syncFieldsToSession(next);
        return next;
      });
      if (!updatedList) {
        setDetailFields((prev) => {
          if (!prev.some((f) => f.id === fieldId)) return prev;
          const next = prev.map((f) => (f.id === fieldId ? { ...f, transforms: clean } : f));
          detailFieldsRef.current = next;
          const sess = activeSessionRef.current;
          const isViewingSaved = Boolean(sess && viewingSavedSessionIdRef?.current === sess.id);
          if (sess?.config.detail?.enabled) {
            const updated: SessionState = {
              ...sess,
              config: {
                ...sess.config,
                detail: { ...sess.config.detail, fields: next.map((f) => ({ ...f })) }
              },
              updatedAt: nowIso()
            };
            activeSessionRef.current = updated;
            setActiveSession(updated);
            if (isViewingSaved) {
              void putSession(updated).catch(() => {});
            }
          }
          return next;
        });
      }
      opfsTrackerRef.current.signature = null;
      setColumnsRevision((r) => r + 1);
    },
    [activeSessionRef, opfsTrackerRef, setActiveSession, syncFieldsToSession, viewingSavedSessionIdRef]
  );

  const splitFieldIntoColumns = useCallback(
    (sourceFieldId: string, separator: string, columnNames: string[], hideOriginal: boolean) => {
      if (!separator || columnNames.length < 2) return;
      const createDerived = (source: FieldDef): FieldDef[] =>
        columnNames.map((name, idx) => ({
          id: `${source.id}_split_${idx}_${uid().slice(-4)}`,
          name: name.trim() || `${source.name || source.id} ${idx + 1}`,
          kind: 'text',
          selector: source.selector,
          derivedFrom: {
            sourceFieldId: source.id,
            separator,
            index: idx
          }
        }));

      const inDraftIdx = draftFieldsRef.current.findIndex((f) => f.id === sourceFieldId);
      if (inDraftIdx >= 0) {
        setDraftFields((prev) => {
          const idx = prev.findIndex((f) => f.id === sourceFieldId);
          if (idx < 0) return prev;
          const source = prev[idx];
          const derived = createDerived(source);
          const next = [...prev];
          if (hideOriginal) {
            next[idx] = { ...source, hidden: true };
          }
          next.splice(idx + 1, 0, ...derived);
          draftFieldsRef.current = next;
          syncFieldsToSession(next);
          return next;
        });
      } else {
        setDetailFields((prev) => {
          const idx = prev.findIndex((f) => f.id === sourceFieldId);
          if (idx < 0) return prev;
          const source = prev[idx];
          const derived = createDerived(source);
          const next = [...prev];
          if (hideOriginal) {
            next[idx] = { ...source, hidden: true };
          }
          next.splice(idx + 1, 0, ...derived);
          detailFieldsRef.current = next;
          const sess = activeSessionRef.current;
          const isViewingSaved = Boolean(sess && viewingSavedSessionIdRef?.current === sess.id);
          if (sess?.config.detail?.enabled) {
            const updated: SessionState = {
              ...sess,
              config: {
                ...sess.config,
                detail: { ...sess.config.detail, fields: next.map((f) => ({ ...f })) }
              },
              updatedAt: nowIso()
            };
            activeSessionRef.current = updated;
            setActiveSession(updated);
            if (isViewingSaved) {
              void putSession(updated).catch(() => {});
            }
          }
          return next;
        });
      }

      opfsTrackerRef.current.signature = null;
      setColumnsRevision((r) => r + 1);
      setRunMessage((tr) => tr('grid.transforms.splitCreatedMessage', { count: columnNames.length }));
    },
    [activeSessionRef, opfsTrackerRef, setActiveSession, setRunMessage, syncFieldsToSession, viewingSavedSessionIdRef]
  );

  return {
    detectedCandidates,
    setDetectedCandidates,
    candidateIndex,
    setCandidateIndex,
    currentPreview,
    setCurrentPreview,
    currentPreviewRef,
    originalFields,
    setOriginalFields,
    draftFields,
    setDraftFields,
    draftFieldsRef,
    detailFields,
    setDetailFields,
    detailFieldsRef,
    detailPreviewByUrl,
    setDetailPreviewByUrl,
    detailPreviewByUrlRef,
    columnsRevision,
    setColumnsRevision,
    applyPreview,
    ensurePreviewFromSession,
    syncFieldsToSession,
    renameField,
    updateField,
    toggleFieldHidden,
    showAllFields,
    reorderField,
    addPickedListField,
    removeField,
    addField,
    resetColumns,
    updateDetailField,
    removeDetailField,
    addDetailField,
    resetDetailFields,
    updateFieldTransforms,
    splitFieldIntoColumns
  };
}
