import { useCallback, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import {
  buildSiteAccessState,
  extractUniqueOrigins,
  listGrantedOrigins,
  parsePermissionRequiredError,
  requestOriginPermissions,
  revokeAllOriginPermissions,
  revokeOriginPermission,
  toHostname,
  toOriginPattern,
  type SiteAccessState
} from '../../../shared/permissions';
import type {
  DashboardCheckIncognitoResponse,
  DashboardOpenExtensionSettingsResponse
} from '../../../shared/protocol';
import {
  DEFAULT_EXTENSION_SETTINGS,
  type ConnectionStatus,
  type ExtensionSettings,
  type SessionState,
  type TargetTab
} from '../../../shared/types';
import { getAllSessions, getStorageSummary } from '../../../storage/db';
import type { AdvancedSettings, StorageSummary } from '../engine/types';
import { setActiveLanguage } from '../i18n';

interface UseExtensionConfigArgs {
  activeTabRef: React.MutableRefObject<TargetTab | null>;
  runLoopRef: React.MutableRefObject<Promise<void> | null>;
  settingsRef: React.MutableRefObject<AdvancedSettings>;
  setSettings: React.Dispatch<React.SetStateAction<AdvancedSettings>>;
  setConn: (status: ConnectionStatus, labelRender?: (tr: TFunction) => string) => void;
  setRunMessage: (value: string | ((tr: TFunction) => string)) => void;
}

export function useExtensionConfig({
  activeTabRef,
  runLoopRef,
  settingsRef,
  setSettings,
  setConn,
  setRunMessage
}: UseExtensionConfigArgs) {
  const [extensionSettings, setExtensionSettings] = useState<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const [incognitoAllowed, setIncognitoAllowed] = useState<boolean>(false);
  const [storageSummary, setStorageSummary] = useState<StorageSummary>({ sessions: 0, rows: 0, logs: 0 });
  const [savedSessions, setSavedSessions] = useState<SessionState[]>([]);
  const [siteAccess, setSiteAccess] = useState<SiteAccessState>({
    origin: null,
    hostname: null,
    granted: false,
    needsGrant: false
  });
  const [grantedOrigins, setGrantedOrigins] = useState<string[]>([]);

  const extensionSettingsRef = useRef<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const siteAccessRef = useRef<SiteAccessState>(siteAccess);
  const grantedOriginsRef = useRef<string[]>(grantedOrigins);

  extensionSettingsRef.current = extensionSettings;
  siteAccessRef.current = siteAccess;
  grantedOriginsRef.current = grantedOrigins;

  const refreshSavedSessions = useCallback(async () => {
    try {
      const sessions = await getAllSessions();
      setSavedSessions(sessions);
    } catch {
      // ignore
    }
  }, []);

  const refreshStorageSummary = useCallback(async () => {
    try {
      const [summary, sessions] = await Promise.all([getStorageSummary(), getAllSessions()]);
      setStorageSummary(summary);
      setSavedSessions(sessions);
    } catch {
      // ignore
    }
  }, []);

  const refreshIncognitoAccess = useCallback(async () => {
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_CHECK_INCOGNITO'
      })) as DashboardCheckIncognitoResponse;
      if (res.ok) setIncognitoAllowed(res.value.allowed);
    } catch {
      // ignore
    }
  }, []);

  const refreshGrantedOrigins = useCallback(async () => {
    try {
      const origins = await listGrantedOrigins();
      grantedOriginsRef.current = origins;
      setGrantedOrigins(origins);
      const tabUrl = activeTabRef.current?.url;
      const tabOrigin = toOriginPattern(tabUrl);
      if (tabOrigin) {
        const isGranted = origins.includes(tabOrigin);
        setSiteAccess((prev) =>
          buildSiteAccessState(tabUrl, isGranted, isGranted ? false : prev.origin === tabOrigin && prev.needsGrant)
        );
      } else {
        setSiteAccess({ origin: null, hostname: null, granted: false, needsGrant: false });
      }
    } catch {
      // ignore
    }
  }, [activeTabRef]);

  const applyTheme = useCallback((theme: ExtensionSettings['theme']) => {
    document.documentElement.dataset.theme = theme;
  }, []);

  const updateExtensionSettings = useCallback(
    (patch: Partial<ExtensionSettings>) => {
      setExtensionSettings((prev) => {
        const next: ExtensionSettings = { ...prev, ...patch };
        extensionSettingsRef.current = next;
        if ('language' in patch) setActiveLanguage(next.language);
        if ('theme' in patch) applyTheme(next.theme);
        void browser.runtime.sendMessage({ type: 'DASHBOARD_SAVE_SETTINGS', settings: next });
        if (!runLoopRef.current) {
          setSettings((cur) => {
            const updated: AdvancedSettings = {
              ...cur,
              delayMs: 'defaultDelayMs' in patch ? next.defaultDelayMs : cur.delayMs,
              jitterMs: 'defaultJitterMs' in patch ? next.defaultJitterMs : cur.jitterMs,
              timeoutMs: 'defaultTimeoutMs' in patch ? next.defaultTimeoutMs : cur.timeoutMs,
              maxRetries: 'defaultMaxRetries' in patch ? next.defaultMaxRetries : cur.maxRetries,
              concurrency: 'defaultConcurrency' in patch ? next.defaultConcurrency : cur.concurrency
            };
            settingsRef.current = updated;
            return updated;
          });
        }
        return next;
      });
    },
    [applyTheme, runLoopRef, setSettings, settingsRef]
  );

  const resetExtensionSettings = useCallback(() => {
    const next = { ...DEFAULT_EXTENSION_SETTINGS };
    extensionSettingsRef.current = next;
    setExtensionSettings(next);
    setActiveLanguage(next.language);
    applyTheme(next.theme);
    void browser.runtime.sendMessage({ type: 'DASHBOARD_SAVE_SETTINGS', settings: next });
    if (!runLoopRef.current) {
      setSettings((cur) => {
        const updated: AdvancedSettings = {
          ...cur,
          delayMs: next.defaultDelayMs,
          jitterMs: next.defaultJitterMs,
          timeoutMs: next.defaultTimeoutMs,
          maxRetries: next.defaultMaxRetries,
          concurrency: next.defaultConcurrency
        };
        settingsRef.current = updated;
        return updated;
      });
    }
  }, [applyTheme, runLoopRef, setSettings, settingsRef]);

  const openExtensionSettings = useCallback(async () => {
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_OPEN_EXTENSION_SETTINGS'
      })) as DashboardOpenExtensionSettingsResponse;
      if (res?.ok && res.value.browser === 'firefox') {
        setRunMessage((tr) => tr('messages.firefoxExtensionsHint'));
      }
    } catch {
      setRunMessage((tr) => tr('messages.firefoxExtensionsHint'));
    }
  }, [setRunMessage]);

  const toggleTheme = useCallback(() => {
    updateExtensionSettings({ theme: extensionSettingsRef.current.theme === 'dark' ? 'light' : 'dark' });
  }, [updateExtensionSettings]);

  const handlePermissionRequiredError = useCallback(
    (rawError: string | undefined | null, fallbackUrl?: string): boolean => {
      const missingOrigin = parsePermissionRequiredError(rawError);
      if (!missingOrigin) return false;
      const targetUrl = missingOrigin !== 'site' ? missingOrigin : fallbackUrl ?? activeTabRef.current?.url;
      const next = buildSiteAccessState(targetUrl, false, true);
      siteAccessRef.current = next;
      setSiteAccess(next);
      setConn('idle', (tr) => tr('connection.needsAccess'));
      setRunMessage((tr) => tr('messages.siteAccessRequired', { host: next.hostname || 'this site' }));
      return true;
    },
    [activeTabRef, setConn, setRunMessage]
  );

  const ensureOriginsOnGesture = useCallback(
    async (urls: Array<string | undefined | null>, baseUrl?: string): Promise<boolean> => {
      const required = extractUniqueOrigins(urls, baseUrl);
      if (required.length === 0) return true;
      const missing = required.filter((o) => !grantedOriginsRef.current.includes(o));
      if (missing.length === 0) return true;

      const approved = await requestOriginPermissions(missing);
      if (approved) {
        const merged = Array.from(new Set([...grantedOriginsRef.current, ...missing])).sort((a, b) =>
          a.localeCompare(b)
        );
        grantedOriginsRef.current = merged;
        setGrantedOrigins(merged);
        const tabUrl = activeTabRef.current?.url;
        const tabOrigin = toOriginPattern(tabUrl);
        if (tabOrigin && merged.includes(tabOrigin)) {
          const next = buildSiteAccessState(tabUrl, true, false);
          siteAccessRef.current = next;
          setSiteAccess(next);
        }
        return true;
      }

      const firstMissing = missing[0];
      const host = toHostname(firstMissing) || toHostname(activeTabRef.current?.url) || 'this site';
      const next = buildSiteAccessState(activeTabRef.current?.url ?? firstMissing, false, true);
      siteAccessRef.current = next;
      setSiteAccess(next);
      setConn('idle', (tr) => tr('connection.needsAccess'));
      setRunMessage((tr) => tr('messages.siteAccessDenied', { host }));
      return false;
    },
    [activeTabRef, setConn, setRunMessage]
  );

  const revokeSiteOrigin = useCallback(
    async (origin: string) => {
      const removed = await revokeOriginPermission(origin);
      if (!removed) return;
      await refreshGrantedOrigins();
      const host = toHostname(origin) || origin;
      setRunMessage((tr) => tr('messages.siteAccessRevoked', { host }));
    },
    [refreshGrantedOrigins, setRunMessage]
  );

  const revokeAllSiteOrigins = useCallback(async () => {
    const removed = await revokeAllOriginPermissions();
    if (!removed) return;
    await refreshGrantedOrigins();
    setRunMessage((tr) => tr('messages.siteAccessRevokedAll'));
  }, [refreshGrantedOrigins, setRunMessage]);

  return {
    extensionSettings,
    setExtensionSettings,
    extensionSettingsRef,
    incognitoAllowed,
    storageSummary,
    savedSessions,
    siteAccess,
    setSiteAccess,
    siteAccessRef,
    grantedOrigins,
    grantedOriginsRef,
    refreshSavedSessions,
    refreshStorageSummary,
    refreshIncognitoAccess,
    refreshGrantedOrigins,
    applyTheme,
    updateExtensionSettings,
    resetExtensionSettings,
    openExtensionSettings,
    toggleTheme,
    handlePermissionRequiredError,
    ensureOriginsOnGesture,
    revokeSiteOrigin,
    revokeAllSiteOrigins
  };
}
