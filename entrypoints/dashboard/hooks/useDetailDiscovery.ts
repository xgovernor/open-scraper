import { useCallback, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type {
  DashboardNavigateTabResponse,
  DashboardPickDetailFieldResponse
} from '../../../shared/protocol';
import type {
  ConnectionStatus,
  FieldDef,
  ScrapedRow,
  SelectionPreview,
  TargetTab
} from '../../../shared/types';
import { runDetailSampling, waitForReady, type CrawlRunnerContext } from '../engine/runner';
import { getRowDetailUrl, normalizeDetailUrl, uid, type AdvancedSettings, type DetailSamplingProgress } from '../engine/types';
import i18nInstance from '../i18n';

interface UseDetailDiscoveryArgs {
  runnerContext: CrawlRunnerContext;
  activeTabRef: React.MutableRefObject<TargetTab | null>;
  currentPreviewRef: React.MutableRefObject<SelectionPreview | null>;
  draftFieldsRef: React.MutableRefObject<FieldDef[]>;
  detailFieldsRef: React.MutableRefObject<FieldDef[]>;
  detailPreviewByUrlRef: React.MutableRefObject<Record<string, ScrapedRow>>;
  settingsRef: React.MutableRefObject<AdvancedSettings>;
  runLoopRef: React.MutableRefObject<Promise<void> | null>;
  isRunning: boolean;
  setDetailFields: React.Dispatch<React.SetStateAction<FieldDef[]>>;
  setDetailPreviewByUrl: React.Dispatch<React.SetStateAction<Record<string, ScrapedRow>>>;
  setSettings: React.Dispatch<React.SetStateAction<AdvancedSettings>>;
  setColumnsRevision: React.Dispatch<React.SetStateAction<number>>;
  setConn: (status: ConnectionStatus, labelRender?: (tr: TFunction) => string) => void;
  setRunMessage: (value: string | ((tr: TFunction) => string)) => void;
  updateTab: (tab: TargetTab | null) => void;
  refreshActiveTab: (forceInspect?: boolean) => Promise<SelectionPreview | null>;
  ensureOriginsOnGesture: (urls: Array<string | undefined | null>, baseUrl?: string) => Promise<boolean>;
  handlePermissionRequiredError: (rawError: string | undefined | null, fallbackUrl?: string) => boolean;
}

export function useDetailDiscovery({
  runnerContext,
  activeTabRef,
  currentPreviewRef,
  draftFieldsRef,
  detailFieldsRef,
  detailPreviewByUrlRef,
  settingsRef,
  runLoopRef,
  isRunning,
  setDetailFields,
  setDetailPreviewByUrl,
  setSettings,
  setColumnsRevision,
  setConn,
  setRunMessage,
  updateTab,
  refreshActiveTab,
  ensureOriginsOnGesture,
  handlePermissionRequiredError
}: UseDetailDiscoveryArgs) {
  const [isSamplingDetails, setIsSamplingDetails] = useState(false);
  const [detailSamplingProgress, setDetailSamplingProgress] = useState<DetailSamplingProgress | null>(null);
  const pickedDetailTabUrlRef = useRef<string | null>(null);

  const sampleDetailFields = useCallback(async () => {
    if (isSamplingDetails || isRunning) return;
    const preview = currentPreviewRef.current;
    const tab = activeTabRef.current;
    if (!preview || !tab) {
      setRunMessage((tr) => tr('messages.inspectOrSelectFirst'));
      return;
    }

    const detailUrlFieldId =
      settingsRef.current.detailUrlFieldId || draftFieldsRef.current.find((f) => f.kind === 'link')?.id || '';
    const sampleUrls: Array<string | undefined | null> = [tab.url, preview.pageUrl];
    if (detailUrlFieldId) {
      for (const row of preview.rows) {
        sampleUrls.push(getRowDetailUrl(row, detailUrlFieldId, preview.pageUrl, draftFieldsRef.current));
      }
    }
    const granted = await ensureOriginsOnGesture(sampleUrls, preview.pageUrl);
    if (!granted) return;

    await runDetailSampling({
      runner: runnerContext,
      preview,
      tab,
      draftFields: draftFieldsRef.current,
      settings: settingsRef.current,
      setIsSamplingDetails,
      setDetailSamplingProgress,
      onFieldsReady: (merged, resolvedFieldId, previewByUrl) => {
        detailFieldsRef.current = merged;
        setDetailFields(merged);
        detailPreviewByUrlRef.current = previewByUrl;
        setDetailPreviewByUrl(previewByUrl);
        setSettings((prev) => {
          const next = { ...prev, detailUrlFieldId: resolvedFieldId };
          settingsRef.current = next;
          return next;
        });
        setColumnsRevision((r) => r + 1);
      }
    });
  }, [
    activeTabRef,
    currentPreviewRef,
    detailFieldsRef,
    detailPreviewByUrlRef,
    draftFieldsRef,
    ensureOriginsOnGesture,
    isRunning,
    isSamplingDetails,
    runnerContext,
    setColumnsRevision,
    setDetailFields,
    setDetailPreviewByUrl,
    setRunMessage,
    setSettings,
    settingsRef
  ]);

  const pickDetailField = useCallback(
    async (targetFieldId?: string) => {
      if (runLoopRef.current || isSamplingDetails) return;
      const preview = currentPreviewRef.current;
      const detailUrlFieldId =
        settingsRef.current.detailUrlFieldId ||
        draftFieldsRef.current.find((f) => f.kind === 'link')?.id ||
        '';
      let sampleUrl: string | null = null;
      if (preview && detailUrlFieldId) {
        for (const row of preview.rows) {
          const url = getRowDetailUrl(row, detailUrlFieldId, preview.pageUrl, draftFieldsRef.current);
          if (url) {
            sampleUrl = url;
            break;
          }
        }
      }
      const granted = await ensureOriginsOnGesture(
        [activeTabRef.current?.url, preview?.pageUrl, sampleUrl],
        preview?.pageUrl
      );
      if (!granted) return;

      if (!activeTabRef.current) await refreshActiveTab();
      let tab = activeTabRef.current;
      if (!tab) {
        setRunMessage((tr) => tr('messages.openHttpTabFirst'));
        return;
      }

      let openedSampleUrl: string | null = null;
      if (preview && tab.url === preview.pageUrl && sampleUrl) {
        openedSampleUrl = sampleUrl;
        setConn('connecting', (tr) => tr('connection.picking'));
        setRunMessage((tr) => tr('messages.openingSampleDetailPage'));
        const nav = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_NAVIGATE_TAB',
          tabId: tab.id,
          url: sampleUrl
        })) as DashboardNavigateTabResponse;
        if (!nav.ok) {
          setConn('connected', (tr) => tr('connection.ready'));
          setRunMessage(nav.error);
          return;
        }
        tab = nav.value.tab;
        pickedDetailTabUrlRef.current = tab.url;
        updateTab(tab);
        await waitForReady(runnerContext, tab.id, settingsRef.current.timeoutMs).catch(() => {});
      }

      setConn('connecting', (tr) => tr('connection.picking'));
      setRunMessage((tr) => tr('messages.pickingDetailField'));
      const response = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_PICK_DETAIL_FIELD',
        tabId: tab.id
      })) as DashboardPickDetailFieldResponse;

      if (!response.ok) {
        if (handlePermissionRequiredError(response.error, tab.url)) return;
        setConn('connected', (tr) => tr('connection.ready'));
        setRunMessage(response.error);
        return;
      }

      setConn('connected', (tr) => tr('connection.ready'));
      const picked = response.value.field;
      const sampleValue = response.value.sampleValue || picked.sampleValue || '';

      const recordPickedPreviewValue = (fieldId: string) => {
        if (!sampleValue.trim()) return;
        const keys = new Set<string>();
        if (openedSampleUrl) keys.add(openedSampleUrl);
        const normalizedTabUrl = normalizeDetailUrl(tab.url, preview?.pageUrl || tab.url);
        if (normalizedTabUrl) keys.add(normalizedTabUrl);
        if (keys.size === 0) return;
        setDetailPreviewByUrl((prev) => {
          const next = { ...prev };
          for (const urlKey of keys) {
            next[urlKey] = { ...(next[urlKey] || {}), [fieldId]: sampleValue };
          }
          detailPreviewByUrlRef.current = next;
          return next;
        });
      };

      if (targetFieldId) {
        let updatedName = picked.name;
        setDetailFields((prev) => {
          const next = prev.map((existing) => {
            if (existing.id !== targetFieldId) return existing;
            const isDefaultName = /^detail\s*\d*$/i.test(existing.name.trim());
            updatedName = isDefaultName ? picked.name : existing.name;
            return {
              ...picked,
              id: existing.id,
              name: updatedName,
              sampleValue: sampleValue.slice(0, 140)
            };
          });
          detailFieldsRef.current = next;
          return next;
        });
        recordPickedPreviewValue(targetFieldId);
        setColumnsRevision((r) => r + 1);
        setRunMessage((tr) =>
          tr('messages.detailFieldUpdated', {
            name: updatedName,
            value: sampleValue.slice(0, 60) || '-'
          })
        );
        return;
      }

      const prevFields = detailFieldsRef.current;
      const usedIds = new Set(prevFields.map((f) => f.id));
      const usedNames = new Set(prevFields.map((f) => f.name.toLowerCase()));
      let finalName = picked.name || i18nInstance.t('grid.defaultDetailColumnName', { index: prevFields.length + 1 });
      const baseName = finalName;
      let n = 2;
      while (usedNames.has(finalName.toLowerCase())) finalName = `${baseName} ${n++}`;

      let finalId = picked.id || `detail_${uid()}`;
      const baseId = finalId;
      let m = 2;
      while (usedIds.has(finalId)) finalId = `${baseId}_${m++}`;

      const nextDetailFields: FieldDef[] = [
        ...prevFields,
        {
          ...picked,
          id: finalId,
          name: finalName,
          sampleValue: sampleValue.slice(0, 140)
        }
      ];
      detailFieldsRef.current = nextDetailFields;
      setDetailFields(nextDetailFields);
      recordPickedPreviewValue(finalId);
      setColumnsRevision((r) => r + 1);
      setRunMessage((tr) =>
        tr('messages.detailFieldPicked', {
          name: finalName,
          value: sampleValue.slice(0, 60) || '-'
        })
      );
    },
    [
      activeTabRef,
      currentPreviewRef,
      detailFieldsRef,
      detailPreviewByUrlRef,
      draftFieldsRef,
      ensureOriginsOnGesture,
      handlePermissionRequiredError,
      isSamplingDetails,
      refreshActiveTab,
      runLoopRef,
      runnerContext,
      setColumnsRevision,
      setConn,
      setDetailFields,
      setDetailPreviewByUrl,
      setRunMessage,
      settingsRef,
      updateTab
    ]
  );

  return {
    isSamplingDetails,
    detailSamplingProgress,
    pickedDetailTabUrlRef,
    sampleDetailFields,
    pickDetailField
  };
}
