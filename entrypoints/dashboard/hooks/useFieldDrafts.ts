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
import type { OpfsExportTracker } from '../engine/exporters';
import { uid, type AdvancedSettings } from '../engine/types';
import i18nInstance from '../i18n';

interface UseFieldDraftsArgs {
  activeTabRef: React.MutableRefObject<TargetTab | null>;
  activeSessionRef: React.MutableRefObject<SessionState | null>;
  setActiveSession: React.Dispatch<React.SetStateAction<SessionState | null>>;
  settingsRef: React.MutableRefObject<AdvancedSettings>;
  setSettings: React.Dispatch<React.SetStateAction<AdvancedSettings>>;
  opfsTrackerRef: React.MutableRefObject<OpfsExportTracker>;
  setRunMessage: (value: string | ((tr: TFunction) => string)) => void;
}

export function useFieldDrafts({
  activeTabRef,
  activeSessionRef,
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
      if (sess && sessionMatchesPreview(sess, currentPreviewRef.current)) {
        sess.config.fields = fields.map((f) => ({ ...f }));
        setActiveSession({ ...sess, config: { ...sess.config, fields: sess.config.fields } });
      }
    },
    [activeSessionRef, setActiveSession]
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

  const updateField = useCallback(
    (fieldId: string, patch: Partial<FieldDef>) => {
      setDraftFields((prev) => {
        const next = prev.map((f) => (f.id === fieldId ? { ...f, ...patch } : f));
        draftFieldsRef.current = next;
        syncFieldsToSession(next);
        return next;
      });
      if ('name' in patch) setColumnsRevision((r) => r + 1);
    },
    [syncFieldsToSession]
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
          if (sess?.config.detail?.enabled) {
            sess.config.detail.fields = next.map((f) => ({ ...f }));
            setActiveSession({ ...sess });
          }
          return next;
        });
      }
      opfsTrackerRef.current.signature = null;
      setColumnsRevision((r) => r + 1);
    },
    [activeSessionRef, opfsTrackerRef, setActiveSession, syncFieldsToSession]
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
    removeField,
    addField,
    resetColumns,
    updateDetailField,
    removeDetailField,
    addDetailField,
    resetDetailFields,
    updateFieldTransforms
  };
}
