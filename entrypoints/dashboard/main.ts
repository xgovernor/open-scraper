import './style.css';
import type {
  DashboardExtractPageResponse,
  DashboardGetActiveTabResponse,
  DashboardGetDraftResponse,
  DashboardNavigateTabResponse,
  DashboardNextResponse,
  DashboardOpenTabResponse,
  DashboardPingTabResponse,
  DashboardPreviewSelectionResponse,
  DashboardSaveDraftResponse,
  DashboardStartPickerResponse
} from '../../shared/protocol';
import type { ConnectionStatus, FieldDef, FieldKind, SelectionPreview, SessionConfig, SessionDraft, SessionState, StoredRow, TargetTab } from '../../shared/types';
import { rowDedupeKey, rowFingerprint } from '../../core/dedupe';
import { expandUrlTemplate } from '../../core/url-range';
import { addRows, getAllSessionRows, getAllSessions, getSession, getSessionRows, putSession } from '../../storage/db';
import { downloadBlob, makeExportName, rowsToCsv, rowsToJsonl } from '../../storage/export';
import { appendTextFile, clearFile, downloadOpfsFile, readTextFile } from '../../storage/opfs-export';

const BENCHMARK_URL = 'https://ratings.com.bd/hospital/page/1';

const statusPill = mustGet<HTMLDivElement>('status-pill');
const tabTitle = mustGet<HTMLElement>('tab-title');
const tabUrl = mustGet<HTMLElement>('tab-url');
const tabIdEl = mustGet<HTMLElement>('tab-id');
const pingResult = mustGet<HTMLPreElement>('ping-result');
const sessionStatus = mustGet<HTMLElement>('session-status');
const connectionStatus = mustGet<HTMLElement>('connection-status');
const refreshBtn = mustGet<HTMLButtonElement>('refresh-tab');
const pingBtn = mustGet<HTMLButtonElement>('ping-tab');
const openBenchmarkBtn = mustGet<HTMLButtonElement>('open-benchmark');
const startPickerBtn = mustGet<HTMLButtonElement>('start-picker');
const addFieldBtn = mustGet<HTMLButtonElement>('add-field');
const refreshPreviewBtn = mustGet<HTMLButtonElement>('refresh-preview');
const saveDraftBtn = mustGet<HTMLButtonElement>('save-draft');
const selectionSource = mustGet<HTMLElement>('selection-source');
const selectionSelector = mustGet<HTMLElement>('selection-selector');
const selectionCount = mustGet<HTMLElement>('selection-count');
const fieldsBody = mustGet<HTMLTableSectionElement>('fields-body');
const dedupeKeySelect = mustGet<HTMLSelectElement>('dedupe-key');
const draftStatus = mustGet<HTMLElement>('draft-status');
const previewHead = mustGet<HTMLTableSectionElement>('preview-head');
const previewBody = mustGet<HTMLTableSectionElement>('preview-body');
const crawlMode = mustGet<HTMLSelectElement>('crawl-mode');
const sessionName = mustGet<HTMLInputElement>('session-name');
const urlTemplateInput = mustGet<HTMLInputElement>('url-template');
const nextSelectorInput = mustGet<HTMLInputElement>('next-selector');
const nextSelectorWrap = mustGet<HTMLElement>('next-selector-wrap');
const urlTemplateWrap = mustGet<HTMLElement>('url-template-wrap');
const advancedToggle = mustGet<HTMLInputElement>('advanced-toggle');
const advancedPanel = mustGet<HTMLElement>('advanced-panel');
const tabSummary = mustGet<HTMLElement>('tab-summary');
const delayMsInput = mustGet<HTMLInputElement>('delay-ms');
const jitterMsInput = mustGet<HTMLInputElement>('jitter-ms');
const timeoutMsInput = mustGet<HTMLInputElement>('timeout-ms');
const maxRetriesInput = mustGet<HTMLInputElement>('max-retries');
const maxPagesInput = mustGet<HTMLInputElement>('max-pages');
const startRunBtn = mustGet<HTMLButtonElement>('start-run');
const pauseRunBtn = mustGet<HTMLButtonElement>('pause-run');
const stopRunBtn = mustGet<HTMLButtonElement>('stop-run');
const exportCsvBtn = mustGet<HTMLButtonElement>('export-csv');
const exportJsonlBtn = mustGet<HTMLButtonElement>('export-jsonl');
const exportXlsxBtn = mustGet<HTMLButtonElement>('export-xlsx');
const runMessage = mustGet<HTMLElement>('run-message');
const lastCheckpoint = mustGet<HTMLElement>('last-checkpoint');
const statPages = mustGet<HTMLElement>('stat-pages');
const statSaved = mustGet<HTMLElement>('stat-saved');
const statExtracted = mustGet<HTMLElement>('stat-extracted');
const statDuplicates = mustGet<HTMLElement>('stat-duplicates');
const recentHead = mustGet<HTMLTableSectionElement>('recent-head');
const recentBody = mustGet<HTMLTableSectionElement>('recent-body');

let activeTab: TargetTab | null = null;
let currentPreview: SelectionPreview | null = null;
let draftFields: FieldDef[] = [];
let activeSession: SessionState | null = null;
let runLoopPromise: Promise<void> | null = null;
let stopRequested = false;
let pauseRequested = false;
const seenFingerprints = new Set<string>();
const seenDedupeKeys = new Set<string>();

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}
function setConnectionStatus(status: ConnectionStatus, label?: string): void {
  statusPill.className = `pill pill-${status}`;
  statusPill.textContent = label ?? status.charAt(0).toUpperCase() + status.slice(1);
  connectionStatus.textContent = status;
}
function setSessionStatus(status: string): void { sessionStatus.textContent = status; }
function renderTab(tab: TargetTab | null): void {
  activeTab = tab;
  tabTitle.textContent = tab?.title ?? '-';
  tabUrl.textContent = tab?.url ?? '-';
  tabIdEl.textContent = tab ? String(tab.id) : '-';
  tabSummary.textContent = tab
    ? 'Ready to scrape the active browser tab.'
    : 'No active http/https tab found. Open a page, then refresh.';
}
function showResult(value: unknown): void { pingResult.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2); }
function setRunMessage(msg: string): void { runMessage.textContent = msg; }
function uid(): string { return `field_${Math.random().toString(36).slice(2, 8)}`; }
function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }
function nowIso(): string { return new Date().toISOString(); }

function renderDedupeOptions(): void {
  const current = dedupeKeySelect.value;
  dedupeKeySelect.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '(none)';
  dedupeKeySelect.appendChild(none);
  for (const field of draftFields) {
    const opt = document.createElement('option');
    opt.value = field.id;
    opt.textContent = field.name || field.id;
    dedupeKeySelect.appendChild(opt);
  }
  if (current && draftFields.some((f) => f.id === current)) dedupeKeySelect.value = current;
}

function renderFields(): void {
  fieldsBody.innerHTML = '';
  draftFields.forEach((field, index) => {
    const tr = document.createElement('tr');
    const nameTd = document.createElement('td');
    const nameInput = document.createElement('input'); nameInput.className = 'input'; nameInput.value = field.name;
    nameInput.addEventListener('input', () => { field.name = nameInput.value; renderDedupeOptions(); renderPreviewTable(); });
    nameTd.appendChild(nameInput);
    const kindTd = document.createElement('td');
    const kindSelect = document.createElement('select'); kindSelect.className = 'select';
    for (const kind of ['text', 'link', 'image', 'attribute'] as FieldKind[]) {
      const opt = document.createElement('option'); opt.value = kind; opt.textContent = kind; if (kind === field.kind) opt.selected = true; kindSelect.appendChild(opt);
    }
    kindSelect.addEventListener('change', () => { field.kind = kindSelect.value as FieldKind; renderPreviewTable(); });
    kindTd.appendChild(kindSelect);
    const selTd = document.createElement('td');
    const selInput = document.createElement('input'); selInput.className = 'input input-mono'; selInput.value = field.selector;
    selInput.addEventListener('input', () => { field.selector = selInput.value; });
    selTd.appendChild(selInput);
    const attrTd = document.createElement('td');
    const attrInput = document.createElement('input'); attrInput.className = 'input'; attrInput.placeholder = field.kind === 'attribute' ? 'alt/title' : ''; attrInput.value = field.attribute ?? '';
    attrInput.addEventListener('input', () => { field.attribute = attrInput.value || undefined; });
    attrTd.appendChild(attrInput);
    const actionsTd = document.createElement('td');
    const removeBtn = document.createElement('button'); removeBtn.className = 'btn btn-small'; removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => { draftFields.splice(index, 1); renderFields(); renderPreviewTable(); });
    actionsTd.appendChild(removeBtn);
    tr.append(nameTd, kindTd, selTd, attrTd, actionsTd);
    fieldsBody.appendChild(tr);
  });
  renderDedupeOptions();
}

function renderPreviewTable(): void {
  previewHead.innerHTML = '';
  previewBody.innerHTML = '';
  if (!currentPreview) return;
  const headRow = document.createElement('tr');
  for (const field of draftFields) { const th = document.createElement('th'); th.textContent = field.name || field.id; headRow.appendChild(th); }
  previewHead.appendChild(headRow);
  for (const row of currentPreview.rows.slice(0, 10)) {
    const tr = document.createElement('tr');
    for (const field of draftFields) { const td = document.createElement('td'); td.textContent = row[field.id] ?? ''; td.title = td.textContent; tr.appendChild(td); }
    previewBody.appendChild(tr);
  }
}

function applyPreview(preview: SelectionPreview): void {
  currentPreview = preview;
  draftFields = preview.fields.map((f) => ({ ...f }));
  selectionSource.textContent = preview.pageTitle || preview.pageUrl;
  selectionSelector.textContent = preview.itemSelector;
  selectionCount.textContent = String(preview.itemCount);
  setSessionStatus(activeSession?.status ?? 'ready');
  renderFields();
  renderPreviewTable();
}

function renderSessionStats(session: SessionState | null): void {
  statPages.textContent = String(session?.totals.pagesVisited ?? 0);
  statSaved.textContent = String(session?.totals.rowsSaved ?? 0);
  statExtracted.textContent = String(session?.totals.rowsExtracted ?? 0);
  statDuplicates.textContent = String(session?.totals.duplicates ?? 0);
  setSessionStatus(session?.status ?? 'idle');
  lastCheckpoint.textContent = `Last checkpoint: ${session?.lastCheckpointAt ?? '-'}${session?.lastError ? ` | Last error: ${session.lastError}` : ''}`;
}

async function renderRecentRows(session: SessionState | null): Promise<void> {
  recentHead.innerHTML = '';
  recentBody.innerHTML = '';
  if (!session) return;
  const rows = await getSessionRows(session.id, 20);
  const fields = session.config.fields;
  const headRow = document.createElement('tr');
  for (const f of fields) { const th = document.createElement('th'); th.textContent = f.name; headRow.appendChild(th); }
  recentHead.appendChild(headRow);
  for (const row of rows) {
    const tr = document.createElement('tr');
    for (const f of fields) { const td = document.createElement('td'); td.textContent = row.data[f.id] ?? ''; td.title = td.textContent; tr.appendChild(td); }
    recentBody.appendChild(tr);
  }
}

async function refreshActiveTab(): Promise<void> {
  setConnectionStatus('connecting', 'Checking tab');
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_GET_ACTIVE_TAB' })) as DashboardGetActiveTabResponse;
  if (!response.ok) { setConnectionStatus('error', 'Error'); showResult(`Failed to get active tab: ${response.error}`); renderTab(null); return; }
  renderTab(response.value.tab);
  if (!response.value.tab) { setConnectionStatus('idle', 'No supported tab'); showResult('No active supported tab found. Open a normal http/https page and click refresh.'); return; }
  setConnectionStatus('idle', 'Tab ready');
  showResult({ activeTab: response.value.tab });
}

async function pingActiveTab(): Promise<void> {
  if (!activeTab) await refreshActiveTab();
  if (!activeTab) return;
  setConnectionStatus('connecting', 'Pinging');
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_PING_TAB', tabId: activeTab.id })) as DashboardPingTabResponse;
  if (!response.ok) { setConnectionStatus('error', 'Disconnected'); showResult({ ok: false, tabId: activeTab.id, error: response.error, hint: 'Open a normal http/https page and ensure the extension is reloaded after build.' }); return; }
  setConnectionStatus('connected', 'Connected');
  showResult({ tabId: activeTab.id, result: response.value.result });
}

async function openBenchmarkPage(): Promise<void> {
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_OPEN_TAB', url: BENCHMARK_URL })) as DashboardOpenTabResponse;
  if (!response.ok) { setConnectionStatus('error', 'Error'); showResult(`Failed to open benchmark page: ${response.error}`); return; }
  renderTab(response.value.tab);
  setConnectionStatus('idle', 'Tab ready');
  showResult({ opened: response.value.tab, note: 'Wait for page load, then click Ping content script.' });
}

async function startPicker(): Promise<void> {
  if (!activeTab) await refreshActiveTab();
  if (!activeTab) return;
  setConnectionStatus('connecting', 'Picking');
  showResult('Picker active on the page. Hover a row/card and click to select (Esc to cancel).');
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_START_PICKER', tabId: activeTab.id })) as DashboardStartPickerResponse;
  if (!response.ok) { setConnectionStatus('error', 'Picker error'); showResult({ ok: false, error: response.error }); return; }
  setConnectionStatus('connected', 'Selected');
  applyPreview(response.value.preview);
  showResult({ ok: true, selected: { selector: response.value.preview.itemSelector, items: response.value.preview.itemCount } });
}

function addField(): void {
  draftFields.push({ id: uid(), name: `Field ${draftFields.length + 1}`, kind: 'text', selector: ':scope' });
  renderFields();
  renderPreviewTable();
}

async function refreshPreview(): Promise<void> {
  if (!activeTab || !currentPreview) { draftStatus.textContent = 'Pick an item on a connected tab first.'; return; }
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_PREVIEW_SELECTION', tabId: activeTab.id, itemSelector: currentPreview.itemSelector, fields: draftFields })) as DashboardPreviewSelectionResponse;
  if (!response.ok) { draftStatus.textContent = `Preview refresh failed: ${response.error}`; return; }
  currentPreview = response.value.preview;
  selectionCount.textContent = String(currentPreview.itemCount);
  renderPreviewTable();
  draftStatus.textContent = 'Preview refreshed from page.';
}

async function saveDraft(): Promise<void> {
  if (!currentPreview) { draftStatus.textContent = 'Pick a repeating item first.'; return; }
  const draft: SessionDraft = { version: 1, createdAt: nowIso(), updatedAt: nowIso(), sourceUrl: currentPreview.pageUrl, pageTitle: currentPreview.pageTitle, itemSelector: currentPreview.itemSelector, fields: draftFields, dedupeKeyFieldId: dedupeKeySelect.value || null, previewRows: currentPreview.rows };
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_SAVE_DRAFT', draft })) as DashboardSaveDraftResponse;
  if (!response.ok) { draftStatus.textContent = `Save failed: ${response.error}`; return; }
  draftStatus.textContent = `Draft saved at ${new Date().toLocaleTimeString()} (${draftFields.length} fields).`;
}

async function loadDraft(): Promise<void> {
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_GET_DRAFT' })) as DashboardGetDraftResponse;
  if (!response.ok || !response.value.draft) return;
  const draft = response.value.draft;
  currentPreview = { itemSelector: draft.itemSelector, itemCount: draft.previewRows.length, fields: draft.fields, rows: draft.previewRows, pageUrl: draft.sourceUrl, pageTitle: draft.pageTitle };
  draftFields = draft.fields.map((f) => ({ ...f }));
  selectionSource.textContent = draft.pageTitle || draft.sourceUrl;
  selectionSelector.textContent = draft.itemSelector;
  selectionCount.textContent = String(draft.previewRows.length);
  dedupeKeySelect.value = draft.dedupeKeyFieldId ?? '';
  renderFields();
  renderPreviewTable();
  if (draft.dedupeKeyFieldId) dedupeKeySelect.value = draft.dedupeKeyFieldId;
  draftStatus.textContent = `Loaded saved draft (${draft.fields.length} fields).`;
  if (!activeSession) setSessionStatus('ready');
}

function getConfigFromUi(): SessionConfig | null {
  if (!currentPreview || draftFields.length === 0) {
    setRunMessage('Pick a list/table first (step 2), then start scraping.');
    return null;
  }
  const selectedMode = crawlMode.value as SessionConfig['mode'] | 'single-page';
  const mode = (selectedMode === 'single-page' ? 'url-range' : selectedMode) as SessionConfig['mode'];
  const config: SessionConfig = {
    mode,
    name: sessionName.value.trim() || 'openscrape-run',
    startUrl: currentPreview.pageUrl,
    urlTemplate: mode === 'url-range' ? (selectedMode === 'single-page' ? currentPreview.pageUrl : urlTemplateInput.value.trim()) : undefined,
    nextSelector: mode === 'next-button' ? nextSelectorInput.value.trim() : undefined,
    itemSelector: currentPreview.itemSelector,
    fields: draftFields.map((f) => ({ ...f })),
    dedupeKeyFieldId: dedupeKeySelect.value || null,
    config: {
      delayMs: Math.max(0, Number(delayMsInput.value || 0)),
      jitterMs: Math.max(0, Number(jitterMsInput.value || 0)),
      timeoutMs: Math.max(1000, Number(timeoutMsInput.value || 15000)),
      maxRetries: Math.max(0, Number(maxRetriesInput.value || 0)),
      maxPages: selectedMode === 'single-page' ? 1 : Math.max(1, Number(maxPagesInput.value || 1)),
      maxScrollsPerPage: Math.max(1, Number(maxPagesInput.value || 1))
    }
  };
  if (mode === 'url-range' && !config.urlTemplate) { setRunMessage('URL template is required for URL-range mode.'); return null; }
  if (mode === 'next-button' && !config.nextSelector) { setRunMessage('Next selector is required for Next-button mode.'); return null; }
  return config;
}

function csvName(session: SessionState) { return `openscrape-${session.id}.csv`; }
function jsonlName(session: SessionState) { return `openscrape-${session.id}.jsonl`; }

async function ensureExportFiles(session: SessionState): Promise<void> {
  const csv = await readTextFile(csvName(session));
  if (csv == null) {
    const header = ['sourceUrl', ...session.config.fields.map((f) => f.name)].join(',') + '\n';
    await clearFile(csvName(session));
    await appendTextFile(csvName(session), header);
  }
  const jsonl = await readTextFile(jsonlName(session));
  if (jsonl == null) await clearFile(jsonlName(session));
}

async function appendRowsToExports(session: SessionState, rows: StoredRow[]): Promise<void> {
  if (rows.length === 0) return;
  await appendTextFile(csvName(session), rowsToCsv(rows, session.config.fields, false));
  await appendTextFile(jsonlName(session), rowsToJsonl(rows, session.config.fields));
}

async function loadSeenKeys(sessionId: string): Promise<void> {
  seenFingerprints.clear();
  seenDedupeKeys.clear();
  const rows = await getAllSessionRows(sessionId);
  for (const row of rows) {
    seenFingerprints.add(row.fingerprint);
    if (row.dedupeKey) seenDedupeKeys.add(row.dedupeKey);
  }
}

function buildSession(config: SessionConfig): SessionState {
  const id = crypto.randomUUID();
  const ts = nowIso();
  return {
    id,
    config,
    status: 'idle',
    createdAt: ts,
    updatedAt: ts,
    currentPageIndex: 0,
    totals: { pagesVisited: 0, rowsExtracted: 0, rowsSaved: 0, duplicates: 0 }
  };
}

async function persistSession(session: SessionState): Promise<void> {
  session.updatedAt = nowIso();
  activeSession = session;
  await putSession(session);
  renderSessionStats(session);
}

async function navigateTo(tabId: number, url: string): Promise<void> {
  const res = (await browser.runtime.sendMessage({ type: 'DASHBOARD_NAVIGATE_TAB', tabId, url })) as DashboardNavigateTabResponse;
  if (!res.ok) throw new Error(res.error);
  renderTab(res.value.tab);
}

async function extractCurrentPage(tabId: number, session: SessionState): Promise<DashboardExtractPageResponse> {
  const res = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_EXTRACT_PAGE',
    tabId,
    itemSelector: session.config.itemSelector,
    fields: session.config.fields
  })) as DashboardExtractPageResponse;
  return res;
}

async function waitForReady(tabId: number, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = (await browser.runtime.sendMessage({ type: 'DASHBOARD_PING_TAB', tabId })) as DashboardPingTabResponse;
    if (res.ok) return;
    await sleep(400);
  }
  throw new Error('Page did not become ready in time');
}

async function processExtraction(session: SessionState, pageIndex: number, sourceUrl: string, rows: Record<string, string>[]): Promise<void> {
  session.totals.rowsExtracted += rows.length;
  const toSave: StoredRow[] = [];
  for (const data of rows) {
    const fingerprint = rowFingerprint(data, session.config.fields);
    const dedupeKey = rowDedupeKey(data, session.config.dedupeKeyFieldId);
    if (seenFingerprints.has(fingerprint) || (dedupeKey && seenDedupeKeys.has(dedupeKey))) {
      session.totals.duplicates++;
      continue;
    }
    seenFingerprints.add(fingerprint);
    if (dedupeKey) seenDedupeKeys.add(dedupeKey);
    toSave.push({ sessionId: session.id, pageIndex, sourceUrl, fingerprint, dedupeKey, data, createdAt: nowIso() });
  }
  const added = await addRows(toSave);
  session.totals.rowsSaved += added.saved;
  await appendRowsToExports(session, toSave.slice(0, added.saved));
}

async function checkpoint(session: SessionState, pageIndex: number, url: string): Promise<void> {
  session.currentPageIndex = pageIndex;
  session.currentUrl = url;
  session.lastCheckpointAt = nowIso();
  await persistSession(session);
  await renderRecentRows(session);
}

function shouldStopSession(session: SessionState): string | null {
  if (stopRequested) return 'stopped by user';
  if (pauseRequested) return 'paused by user';
  return null;
}

async function runUrlRange(session: SessionState, tabId: number): Promise<void> {
  const urls = expandUrlTemplate(session.config.urlTemplate || session.config.startUrl);
  const startIndex = Math.max(0, session.currentPageIndex);
  for (let i = startIndex; i < urls.length; i++) {
    const interrupt = shouldStopSession(session);
    if (interrupt) {
      session.status = pauseRequested ? 'paused' : 'stopped';
      session.lastError = interrupt;
      await persistSession(session);
      return;
    }
    if (session.totals.pagesVisited >= session.config.config.maxPages) {
      session.status = 'done';
      session.finishedAt = nowIso();
      await persistSession(session);
      setRunMessage('Reached max pages limit.');
      return;
    }
    const url = urls[i];
    setRunMessage(`Navigating to page ${i + 1}/${urls.length}: ${url}`);
    let attempt = 0;
    let success = false;
    while (attempt <= session.config.config.maxRetries && !success) {
      try {
        await navigateTo(tabId, url);
        await waitForReady(tabId, session.config.config.timeoutMs);
        const extractionRes = await extractCurrentPage(tabId, session);
        if (!extractionRes.ok) throw new Error(extractionRes.error);
        if (extractionRes.value.blocked) {
          session.status = 'error';
          session.lastError = `Blocked: ${extractionRes.value.blocked} (${url})`;
          await checkpoint(session, i, url);
          setRunMessage(session.lastError);
          return;
        }
        await processExtraction(session, i + 1, extractionRes.value.extraction.url, extractionRes.value.extraction.rows);
        session.totals.pagesVisited++;
        await checkpoint(session, i + 1, extractionRes.value.extraction.url);
        success = true;
      } catch (error) {
        attempt++;
        const msg = error instanceof Error ? error.message : String(error);
        session.lastError = `Attempt ${attempt}/${session.config.config.maxRetries + 1} failed on ${url}: ${msg}`;
        await persistSession(session);
        if (attempt > session.config.config.maxRetries) {
          session.status = 'error';
          await persistSession(session);
          setRunMessage(session.lastError);
          return;
        }
        await sleep(session.config.config.delayMs + attempt * 500);
      }
    }
    const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
    await sleep(session.config.config.delayMs + jitter);
  }
  session.status = 'done';
  session.finishedAt = nowIso();
  session.lastError = undefined;
  await persistSession(session);
  setRunMessage('URL-range crawl completed.');
}

async function runNextButton(session: SessionState, tabId: number): Promise<void> {
  const nextSelector = session.config.nextSelector;
  if (!nextSelector) throw new Error('Missing next selector');
  // start from current page in tab
  let pageIndex = session.currentPageIndex || 0;
  while (session.totals.pagesVisited < session.config.config.maxPages) {
    const interrupt = shouldStopSession(session);
    if (interrupt) { session.status = pauseRequested ? 'paused' : 'stopped'; session.lastError = interrupt; await persistSession(session); return; }
    setRunMessage(`Extracting page ${pageIndex + 1} (next-button mode)...`);
    await waitForReady(tabId, session.config.config.timeoutMs);
    const extractionRes = await extractCurrentPage(tabId, session);
    if (!extractionRes.ok) throw new Error(extractionRes.error);
    if (extractionRes.value.blocked) {
      session.status = 'error'; session.lastError = `Blocked: ${extractionRes.value.blocked}`; await checkpoint(session, pageIndex, extractionRes.value.extraction.url); setRunMessage(session.lastError); return;
    }
    await processExtraction(session, pageIndex + 1, extractionRes.value.extraction.url, extractionRes.value.extraction.rows);
    session.totals.pagesVisited++;
    await checkpoint(session, pageIndex + 1, extractionRes.value.extraction.url);

    const nextRes = (await browser.runtime.sendMessage({ type: 'DASHBOARD_CLICK_NEXT', tabId, nextSelector, itemSelector: session.config.itemSelector, timeoutMs: session.config.config.timeoutMs })) as DashboardNextResponse;
    if (!nextRes.ok) throw new Error(nextRes.error);
    if (nextRes.value.blocked) { session.status = 'error'; session.lastError = `Blocked: ${nextRes.value.blocked}`; await persistSession(session); return; }
    if (!nextRes.value.changed) { session.status = 'done'; session.finishedAt = nowIso(); await persistSession(session); setRunMessage('No next page detected. Crawl finished.'); return; }
    pageIndex++;
    const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
    await sleep(session.config.config.delayMs + jitter);
  }
  session.status = 'done'; session.finishedAt = nowIso(); await persistSession(session); setRunMessage('Reached max pages limit.');
}

async function runInfiniteScroll(session: SessionState, tabId: number): Promise<void> {
  let pageIndex = session.currentPageIndex || 0;
  let stagnantRounds = 0;
  while (session.totals.pagesVisited < session.config.config.maxPages) {
    const interrupt = shouldStopSession(session);
    if (interrupt) { session.status = pauseRequested ? 'paused' : 'stopped'; session.lastError = interrupt; await persistSession(session); return; }
    setRunMessage(`Extracting scroll batch ${pageIndex + 1}...`);
    await waitForReady(tabId, session.config.config.timeoutMs);
    const extractionRes = await extractCurrentPage(tabId, session);
    if (!extractionRes.ok) throw new Error(extractionRes.error);
    if (extractionRes.value.blocked) { session.status = 'error'; session.lastError = `Blocked: ${extractionRes.value.blocked}`; await checkpoint(session, pageIndex, extractionRes.value.extraction.url); setRunMessage(session.lastError); return; }
    const before = session.totals.rowsSaved;
    await processExtraction(session, pageIndex + 1, extractionRes.value.extraction.url, extractionRes.value.extraction.rows);
    const gained = session.totals.rowsSaved - before;
    session.totals.pagesVisited++;
    await checkpoint(session, pageIndex + 1, extractionRes.value.extraction.url);
    if (gained === 0) stagnantRounds++; else stagnantRounds = 0;
    if (stagnantRounds >= 3) { session.status = 'done'; session.finishedAt = nowIso(); await persistSession(session); setRunMessage('No new rows after repeated scrolls. Crawl finished.'); return; }

    const nextRes = (await browser.runtime.sendMessage({ type: 'DASHBOARD_SCROLL_NEXT', tabId, itemSelector: session.config.itemSelector, timeoutMs: session.config.config.timeoutMs })) as DashboardNextResponse;
    if (!nextRes.ok) throw new Error(nextRes.error);
    if (nextRes.value.blocked) { session.status = 'error'; session.lastError = `Blocked: ${nextRes.value.blocked}`; await persistSession(session); return; }
    if (!nextRes.value.changed) stagnantRounds++;
    pageIndex++;
    const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
    await sleep(session.config.config.delayMs + jitter);
  }
  session.status = 'done'; session.finishedAt = nowIso(); await persistSession(session); setRunMessage('Reached max scroll batches limit.');
}

async function startOrResumeRun(): Promise<void> {
  if (runLoopPromise) { setRunMessage('A run is already in progress.'); return; }
  if (!activeTab) await refreshActiveTab();
  if (!activeTab) { setRunMessage('Open a supported http/https tab first.'); return; }

  pauseRequested = false;
  stopRequested = false;

  if (activeSession && activeSession.status === 'paused') {
    await ensureExportFiles(activeSession);
    await loadSeenKeys(activeSession.id);
  } else {
    const config = getConfigFromUi();
    if (!config) return;
    activeSession = buildSession(config);
    await ensureExportFiles(activeSession);
    await loadSeenKeys(activeSession.id);
  }

  activeSession.status = 'running';
  activeSession.startedAt = activeSession.startedAt ?? nowIso();
  activeSession.lastError = undefined;
  await persistSession(activeSession);
  setRunMessage('Run started...');

  const session = activeSession;
  const tabId = activeTab.id;
  runLoopPromise = (async () => {
    try {
      if (session.config.mode === 'url-range') await runUrlRange(session, tabId);
      else if (session.config.mode === 'next-button') await runNextButton(session, tabId);
      else await runInfiniteScroll(session, tabId);
    } catch (error) {
      session.status = 'error';
      session.lastError = error instanceof Error ? error.message : String(error);
      await persistSession(session);
      setRunMessage(`Run failed: ${session.lastError}`);
    } finally {
      runLoopPromise = null;
      renderSessionStats(session);
      await renderRecentRows(session);
    }
  })();
  await runLoopPromise;
}

async function pauseRun(): Promise<void> {
  if (!activeSession || activeSession.status !== 'running') { setRunMessage('No running session to pause.'); return; }
  pauseRequested = true;
  setRunMessage('Pause requested. Will checkpoint after current step.');
}

async function stopRun(): Promise<void> {
  if (!activeSession || activeSession.status !== 'running') { setRunMessage('No running session to stop.'); return; }
  stopRequested = true;
  setRunMessage('Stop requested. Will checkpoint after current step.');
}

async function exportCsv(): Promise<void> {
  if (!activeSession) { setRunMessage('No session to export.'); return; }
  const ok = await downloadOpfsFile(csvName(activeSession), makeExportName(activeSession, 'csv'), 'text/csv;charset=utf-8');
  if (ok) { setRunMessage('CSV exported.'); return; }
  const rows = await getAllSessionRows(activeSession.id);
  downloadBlob(makeExportName(activeSession, 'csv'), new Blob([rowsToCsv(rows, activeSession.config.fields)], { type: 'text/csv;charset=utf-8' }));
  setRunMessage(`CSV exported (${rows.length} rows).`);
}
async function exportJsonl(): Promise<void> {
  if (!activeSession) { setRunMessage('No session to export.'); return; }
  const ok = await downloadOpfsFile(jsonlName(activeSession), makeExportName(activeSession, 'jsonl'), 'application/x-ndjson;charset=utf-8');
  if (ok) { setRunMessage('JSONL exported.'); return; }
  const rows = await getAllSessionRows(activeSession.id);
  downloadBlob(makeExportName(activeSession, 'jsonl'), new Blob([rowsToJsonl(rows, activeSession.config.fields)], { type: 'application/x-ndjson;charset=utf-8' }));
  setRunMessage(`JSONL exported (${rows.length} rows).`);
}
async function exportXlsx(): Promise<void> {
  if (!activeSession) { setRunMessage('No session to export.'); return; }
  // XLSX post-run: simple local SheetJS-free fallback as .xls HTML table (Excel-compatible) to avoid heavy dep and keep local.
  const rows = await getAllSessionRows(activeSession.id);
  const fields = activeSession.config.fields;
  const esc = (v: string) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const header = ['sourceUrl', ...fields.map((f) => f.name)];
  const table = '<table><thead><tr>' + header.map((h) => `<th>${esc(h)}</th>`).join('') + '</tr></thead><tbody>' +
    rows.map((r) => '<tr>' + [r.sourceUrl, ...fields.map((f) => r.data[f.id] ?? '')].map((v) => `<td>${esc(v)}</td>`).join('') + '</tr>').join('') +
    '</tbody></table>';
  const html = `<!doctype html><html><head><meta charset="UTF-8"></head><body>${table}</body></html>`;
  downloadBlob(makeExportName(activeSession, 'xls'), new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8' }));
  setRunMessage(`Excel (.xls) exported (${rows.length} rows).`);
}

function syncModeUi(): void {
  const mode = crawlMode.value;
  urlTemplateWrap.style.display = mode === 'url-range' ? '' : 'none';
  nextSelectorWrap.style.display = mode === 'next-button' ? '' : 'none';
}
function syncAdvancedUi(): void {
  advancedPanel.style.display = advancedToggle.checked ? '' : 'none';
}

async function restoreLastSession(): Promise<void> {
  const sessions = await getAllSessions();
  if (sessions.length === 0) return;
  const session = sessions[0];
  activeSession = session;
  renderSessionStats(session);
  await renderRecentRows(session);
  crawlMode.value = session.config.mode;
  sessionName.value = session.config.name;
  urlTemplateInput.value = session.config.urlTemplate ?? session.config.startUrl;
  nextSelectorInput.value = session.config.nextSelector ?? '';
  delayMsInput.value = String(session.config.config.delayMs);
  jitterMsInput.value = String(session.config.config.jitterMs);
  timeoutMsInput.value = String(session.config.config.timeoutMs);
  maxRetriesInput.value = String(session.config.config.maxRetries);
  maxPagesInput.value = String(session.config.config.maxPages);
  if (!currentPreview && session.config.fields.length > 0) {
    currentPreview = { itemSelector: session.config.itemSelector, itemCount: 0, fields: session.config.fields, rows: [], pageUrl: session.config.startUrl, pageTitle: session.config.name };
    draftFields = session.config.fields.map((f) => ({ ...f }));
    selectionSource.textContent = session.config.name;
    selectionSelector.textContent = session.config.itemSelector;
    selectionCount.textContent = '0';
    renderFields();
    renderPreviewTable();
    if (session.config.dedupeKeyFieldId) dedupeKeySelect.value = session.config.dedupeKeyFieldId;
  }
  syncModeUi();
  if (session.status === 'running') {
    session.status = 'paused';
    session.lastError = session.lastError || 'Interrupted; ready to resume from checkpoint.';
    await persistSession(session);
    setRunMessage('Previous run was interrupted. Click Start scraping to continue from checkpoint.');
  } else if (session.status === 'paused') {
    setRunMessage('Paused session loaded. Click Start scraping to continue from checkpoint.');
  } else {
    setRunMessage(`Loaded session: ${session.status}.`);
  }
}

refreshBtn.addEventListener('click', () => void refreshActiveTab());
pingBtn.addEventListener('click', () => void pingActiveTab());
openBenchmarkBtn.addEventListener('click', () => void openBenchmarkPage());
startPickerBtn.addEventListener('click', () => void startPicker());
addFieldBtn.addEventListener('click', addField);
refreshPreviewBtn.addEventListener('click', () => void refreshPreview());
saveDraftBtn.addEventListener('click', () => void saveDraft());
startRunBtn.addEventListener('click', () => void startOrResumeRun());
pauseRunBtn.addEventListener('click', () => void pauseRun());
stopRunBtn.addEventListener('click', () => void stopRun());
exportCsvBtn.addEventListener('click', () => void exportCsv());
exportJsonlBtn.addEventListener('click', () => void exportJsonl());
exportXlsxBtn.addEventListener('click', () => void exportXlsx());
crawlMode.addEventListener('change', syncModeUi);
advancedToggle.addEventListener('change', syncAdvancedUi);

syncModeUi();
syncAdvancedUi();
setSessionStatus('idle');
void refreshActiveTab();
void loadDraft();
void restoreLastSession();
