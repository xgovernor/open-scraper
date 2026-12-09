import './style.css';
import type {
  DashboardAutoInspectResponse,
  DashboardExtractPageResponse,
  DashboardGetActiveTabResponse,
  DashboardNavigateTabResponse,
  DashboardNextResponse,
  DashboardPickNextResponse,
  DashboardPingTabResponse,
  DashboardPreviewSelectionResponse,
  DashboardSaveDraftResponse,
  DashboardStartPickerResponse
} from '../../shared/protocol';
import type {
  ConnectionStatus,
  ContainerDna,
  ElementDna,
  FieldDef,
  FieldKind,
  SelectionPreview,
  SessionConfig,
  SessionDraft,
  SessionState,
  StoredRow,
  TargetTab
} from '../../shared/types';
import { rowDedupeKey, rowFingerprint } from '../../core/dedupe';
import { sleep } from '../../core/scroll';
import { expandUrlTemplate } from '../../core/url-range';
import { addRows, getAllSessionRows, getAllSessions, getSessionRows, putSession } from '../../storage/db';
import { csvHeaderLine, downloadBlob, makeExportName, rowsToCsv, rowsToJsonl } from '../../storage/export';
import { appendTextFile, clearFile, readTextFile } from '../../storage/opfs-export';

const pageTitleEl = mustGet<HTMLHeadingElement>('page-title');
const tabUrlEl = mustGet<HTMLElement>('tab-url');
const statusPill = mustGet<HTMLDivElement>('status-pill');

const startRunBtn = mustGet<HTMLButtonElement>('start-run');
const pauseRunBtn = mustGet<HTMLButtonElement>('pause-run');
const stopRunBtn = mustGet<HTMLButtonElement>('stop-run');
const tryAnotherBtn = mustGet<HTMLButtonElement>('try-another-table');
const startPickerBtn = mustGet<HTMLButtonElement>('start-picker');
const pickNextBtn = mustGet<HTMLButtonElement>('pick-next');
const advancedToggleBtn = mustGet<HTMLButtonElement>('advanced-toggle-btn');
const advancedPanel = mustGet<HTMLElement>('advanced-panel');

const statPages = mustGet<HTMLElement>('stat-pages');
const statSaved = mustGet<HTMLElement>('stat-saved');
const statExtracted = mustGet<HTMLElement>('stat-extracted');
const statDuplicates = mustGet<HTMLElement>('stat-duplicates');
const statTime = mustGet<HTMLElement>('stat-time');
const runMessage = mustGet<HTMLElement>('run-message');

const crawlMode = mustGet<HTMLSelectElement>('crawl-mode');
const sessionName = mustGet<HTMLInputElement>('session-name');
const urlTemplateInput = mustGet<HTMLInputElement>('url-template');
const nextSelectorInput = mustGet<HTMLInputElement>('next-selector');
const nextSelectorWrap = mustGet<HTMLElement>('next-selector-wrap');
const urlTemplateWrap = mustGet<HTMLElement>('url-template-wrap');
const delayMsInput = mustGet<HTMLInputElement>('delay-ms');
const jitterMsInput = mustGet<HTMLInputElement>('jitter-ms');
const timeoutMsInput = mustGet<HTMLInputElement>('timeout-ms');
const maxRetriesInput = mustGet<HTMLInputElement>('max-retries');
const maxPagesInput = mustGet<HTMLInputElement>('max-pages');
const dedupeKeySelect = mustGet<HTMLSelectElement>('dedupe-key');
const selectionSelectorEl = mustGet<HTMLElement>('selection-selector');
const fieldsBody = mustGet<HTMLTableSectionElement>('fields-body');
const saveDraftBtn = mustGet<HTMLButtonElement>('save-draft');
const draftStatus = mustGet<HTMLElement>('draft-status');
const lastCheckpoint = mustGet<HTMLElement>('last-checkpoint');

const tableModeBadge = mustGet<HTMLElement>('table-mode-badge');
const selectionCount = mustGet<HTMLElement>('selection-count');
const tableCandidateInfo = mustGet<HTMLElement>('table-candidate-info');
const refreshPreviewBtn = mustGet<HTMLButtonElement>('refresh-preview');
const addFieldBtn = mustGet<HTMLButtonElement>('add-field');
const resetColumnsBtn = mustGet<HTMLButtonElement>('reset-columns');
const exportCsvBtn = mustGet<HTMLButtonElement>('export-csv');
const exportXlsxBtn = mustGet<HTMLButtonElement>('export-xlsx');
const exportJsonlBtn = mustGet<HTMLButtonElement>('export-jsonl');
const copyAllBtn = mustGet<HTMLButtonElement>('copy-all');

const excelEmpty = mustGet<HTMLElement>('excel-empty');
const excelEmptyText = mustGet<HTMLElement>('excel-empty-text');
const excelWrap = mustGet<HTMLElement>('excel-wrap');
const previewHead = mustGet<HTMLTableSectionElement>('preview-head');
const previewBody = mustGet<HTMLTableSectionElement>('preview-body');

let activeTab: TargetTab | null = null;
let detectedCandidates: SelectionPreview[] = [];
let candidateIndex = 0;
let currentPreview: SelectionPreview | null = null;
let currentNextDna: ElementDna | undefined;
let originalFields: FieldDef[] = [];
let draftFields: FieldDef[] = [];
let activeSession: SessionState | null = null;
let runLoopPromise: Promise<void> | null = null;
let stopRequested = false;
let pauseRequested = false;
let advancedOpen = false;
let runStartedAtMs: number | null = null;
let elapsedTimer: ReturnType<typeof setInterval> | undefined;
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
}

function setRunMessage(msg: string): void {
  runMessage.textContent = msg;
  runMessage.title = msg;
}

function uid(): string {
  return `field_${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function formatDuration(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${secs % 60}s`;
}

function startElapsedTimer(): void {
  stopElapsedTimer();
  runStartedAtMs = Date.now();
  statTime.textContent = '0s';
  elapsedTimer = setInterval(() => {
    if (runStartedAtMs !== null) statTime.textContent = formatDuration(Date.now() - runStartedAtMs);
  }, 1000);
}

function stopElapsedTimer(): void {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = undefined;
  }
}

function renderTab(tab: TargetTab | null): void {
  activeTab = tab;
  if (tab) {
    pageTitleEl.textContent = tab.title || tab.url;
    pageTitleEl.title = tab.title || tab.url;
    document.title = `OpenScrape — ${tab.title || tab.url}`;
    tabUrlEl.textContent = tab.url;
    tabUrlEl.title = tab.url;
    if (!urlTemplateInput.value.trim()) urlTemplateInput.value = tab.url;
  } else {
    pageTitleEl.textContent = 'No active webpage';
    pageTitleEl.title = '';
    document.title = 'OpenScrape';
    tabUrlEl.textContent = 'Open a normal http/https webpage in your browser.';
    tabUrlEl.title = '';
  }
}

function updateRunButtons(): void {
  const isRunning = Boolean(runLoopPromise);
  const isPaused = activeSession?.status === 'paused' && sessionMatchesCurrentSelection(activeSession);
  startRunBtn.style.display = isRunning ? 'none' : '';
  pauseRunBtn.style.display = isRunning ? '' : 'none';
  stopRunBtn.style.display = isRunning ? '' : 'none';
  startRunBtn.disabled = isRunning || !currentPreview;
  startRunBtn.textContent = isPaused ? '▶ Resume' : '▶ Start scraping';
  pauseRunBtn.disabled = !isRunning;
  stopRunBtn.disabled = !isRunning;

  const hasCandidates = detectedCandidates.length > 1;
  tryAnotherBtn.disabled = isRunning || !hasCandidates;
  tryAnotherBtn.textContent = detectedCandidates.length > 1
    ? `Try another table (${candidateIndex + 1}/${detectedCandidates.length})`
    : 'Try another table';
}

function sessionMatchesCurrentSelection(session: SessionState | null): boolean {
  if (!session || !currentPreview) return false;
  return session.config.itemSelector === currentPreview.itemSelector && session.config.startUrl === currentPreview.pageUrl;
}

function syncSessionFields(): void {
  if (activeSession && sessionMatchesCurrentSelection(activeSession)) {
    activeSession.config.fields = draftFields.map((f) => ({ ...f }));
  }
}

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

function renderAdvancedFields(): void {
  fieldsBody.innerHTML = '';
  draftFields.forEach((field, index) => {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    const nameInput = document.createElement('input');
    nameInput.className = 'input';
    nameInput.value = field.name;
    nameInput.addEventListener('input', () => {
      field.name = nameInput.value;
      syncSessionFields();
      renderDedupeOptions();
      const headerInput = previewHead.querySelectorAll<HTMLInputElement>('.excel-th-input')[index];
      if (headerInput && headerInput.value !== field.name) headerInput.value = field.name;
    });
    nameTd.appendChild(nameInput);

    const kindTd = document.createElement('td');
    const kindSelect = document.createElement('select');
    kindSelect.className = 'select';
    for (const kind of ['text', 'link', 'image', 'attribute'] as FieldKind[]) {
      const opt = document.createElement('option');
      opt.value = kind;
      opt.textContent = kind;
      if (kind === field.kind) opt.selected = true;
      kindSelect.appendChild(opt);
    }
    kindSelect.addEventListener('change', () => {
      field.kind = kindSelect.value as FieldKind;
      syncSessionFields();
      void renderDataTable();
    });
    kindTd.appendChild(kindSelect);

    const selTd = document.createElement('td');
    const selInput = document.createElement('input');
    selInput.className = 'input input-mono';
    selInput.value = field.selector;
    selInput.addEventListener('input', () => {
      field.selector = selInput.value;
      syncSessionFields();
    });
    selTd.appendChild(selInput);

    const attrTd = document.createElement('td');
    const attrInput = document.createElement('input');
    attrInput.className = 'input';
    attrInput.placeholder = field.kind === 'attribute' ? 'alt/title' : '';
    attrInput.value = field.attribute ?? '';
    attrInput.addEventListener('input', () => {
      field.attribute = attrInput.value || undefined;
      syncSessionFields();
    });
    attrTd.appendChild(attrInput);

    const actionsTd = document.createElement('td');
    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn btn-sm';
    removeBtn.textContent = '×';
    removeBtn.title = 'Remove column';
    removeBtn.addEventListener('click', () => removeColumn(index));
    actionsTd.appendChild(removeBtn);

    tr.append(nameTd, kindTd, selTd, attrTd, actionsTd);
    fieldsBody.appendChild(tr);
  });
  renderDedupeOptions();
}

function removeColumn(index: number): void {
  if (draftFields.length <= 1) {
    setRunMessage('Keep at least one column.');
    return;
  }
  draftFields.splice(index, 1);
  syncSessionFields();
  renderAdvancedFields();
  void renderDataTable();
}

async function renderDataTable(): Promise<void> {
  previewHead.innerHTML = '';
  previewBody.innerHTML = '';

  const showSessionRows =
    activeSession &&
    sessionMatchesCurrentSelection(activeSession) &&
    activeSession.totals.rowsSaved > 0;

  let rowsData: Array<Record<string, string>> = [];
  if (showSessionRows && activeSession) {
    const stored = await getSessionRows(activeSession.id, 200);
    rowsData = stored.map((r) => r.data);
    tableModeBadge.textContent = activeSession.status === 'running' ? 'Scraping live' : 'Collected';
    selectionCount.textContent = String(activeSession.totals.rowsSaved);
  } else if (currentPreview) {
    rowsData = currentPreview.rows;
    tableModeBadge.textContent = 'Preview';
    selectionCount.textContent = String(currentPreview.itemCount);
  } else {
    tableModeBadge.textContent = 'Preview';
    selectionCount.textContent = '0';
  }

  if (!currentPreview || draftFields.length === 0) {
    excelWrap.style.display = 'none';
    excelEmpty.style.display = '';
    return;
  }

  excelEmpty.style.display = 'none';
  excelWrap.style.display = '';

  const headRow = document.createElement('tr');
  const numTh = document.createElement('th');
  numTh.className = 'excel-row-num-th';
  numTh.textContent = '#';
  headRow.appendChild(numTh);

  draftFields.forEach((field, index) => {
    const th = document.createElement('th');
    const cell = document.createElement('div');
    cell.className = 'excel-th-cell';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'excel-th-input';
    input.value = field.name || field.id;
    input.title = 'Click to rename column';
    input.setAttribute('aria-label', `Column header ${field.name || field.id}`);
    input.addEventListener('input', () => {
      field.name = input.value;
      syncSessionFields();
      renderDedupeOptions();
      const advInput = fieldsBody.querySelectorAll<HTMLInputElement>('tr td:first-child input')[index];
      if (advInput && advInput.value !== field.name) advInput.value = field.name;
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'col-remove-btn';
    delBtn.textContent = '×';
    delBtn.title = 'Remove column';
    delBtn.addEventListener('click', () => removeColumn(index));

    cell.append(input, delBtn);
    th.appendChild(cell);
    headRow.appendChild(th);
  });
  previewHead.appendChild(headRow);

  if (rowsData.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = draftFields.length + 1;
    td.className = 'muted';
    td.style.padding = '16px';
    td.textContent = 'No rows extracted yet for this selection.';
    tr.appendChild(td);
    previewBody.appendChild(tr);
    return;
  }

  rowsData.forEach((row, idx) => {
    const tr = document.createElement('tr');
    const numTd = document.createElement('td');
    numTd.className = 'excel-row-num';
    numTd.textContent = String(idx + 1);
    tr.appendChild(numTd);

    for (const field of draftFields) {
      const td = document.createElement('td');
      const val = row[field.id] ?? '';
      td.textContent = val;
      td.title = val;
      tr.appendChild(td);
    }
    previewBody.appendChild(tr);
  });
}

function applyPreview(preview: SelectionPreview, candidateSummary?: string): void {
  currentPreview = preview;
  originalFields = preview.fields.map((f) => ({ ...f }));
  draftFields = preview.fields.map((f) => ({ ...f }));
  selectionSelectorEl.textContent = preview.itemSelector;
  tableCandidateInfo.textContent = candidateSummary ?? '';
  if (!urlTemplateInput.value.trim() || urlTemplateInput.value === activeTab?.url) {
    urlTemplateInput.value = preview.pageUrl;
  }
  renderAdvancedFields();
  void renderDataTable();
  updateRunButtons();
}

function renderSessionStats(session: SessionState | null): void {
  statPages.textContent = String(session?.totals.pagesVisited ?? 0);
  statSaved.textContent = String(session?.totals.rowsSaved ?? 0);
  statExtracted.textContent = String(session?.totals.rowsExtracted ?? 0);
  statDuplicates.textContent = String(session?.totals.duplicates ?? 0);
  lastCheckpoint.textContent = `Last checkpoint: ${session?.lastCheckpointAt ?? '-'}${session?.lastError ? ` | ${session.lastError}` : ''}`;
  updateRunButtons();
}

async function autoInspectActiveTab(): Promise<void> {
  if (!activeTab) return;
  setConnectionStatus('connecting', 'Inspecting');
  setRunMessage('Inspecting page for tables and lists...');
  const res = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_AUTO_INSPECT',
    tabId: activeTab.id,
    maxRows: 50
  })) as DashboardAutoInspectResponse;

  if (!res.ok) {
    setConnectionStatus('error', 'Disconnected');
    detectedCandidates = [];
    candidateIndex = 0;
    currentPreview = null;
    draftFields = [];
    excelEmptyText.textContent = `Could not inspect this page: ${res.error}`;
    setRunMessage(res.error);
    await renderDataTable();
    updateRunButtons();
    return;
  }

  detectedCandidates = res.value.candidates;
  candidateIndex = 0;

  if (detectedCandidates.length > 0) {
    setConnectionStatus('connected', 'Ready');
    const first = detectedCandidates[0];
    const summary = detectedCandidates.length > 1 ? `Table 1/${detectedCandidates.length}` : 'Auto-detected';
    applyPreview(first, summary);
    setRunMessage(`Found ${first.itemCount} items (${first.fields.length} columns). Ready to scrape or export.`);
  } else {
    setConnectionStatus('connected', 'Connected');
    currentPreview = null;
    draftFields = [];
    tableCandidateInfo.textContent = '';
    excelEmptyText.innerHTML = 'No repeating table or list was auto-detected. Click <strong>Pick element</strong> to select items on the page.';
    setRunMessage('No table auto-detected. Click Pick element to select manually.');
    await renderDataTable();
    updateRunButtons();
  }
}

async function refreshActiveTab(): Promise<void> {
  if (runLoopPromise) return;
  setConnectionStatus('connecting', 'Checking tab');
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_GET_ACTIVE_TAB' })) as DashboardGetActiveTabResponse;
  if (!response.ok) {
    setConnectionStatus('error', 'Error');
    renderTab(null);
    setRunMessage(`Failed to detect active tab: ${response.error}`);
    excelEmptyText.textContent = 'Could not read active browser tab.';
    await renderDataTable();
    updateRunButtons();
    return;
  }
  renderTab(response.value.tab);
  if (!response.value.tab) {
    setConnectionStatus('idle', 'No tab');
    detectedCandidates = [];
    currentPreview = null;
    draftFields = [];
    excelEmptyText.innerHTML = 'Open a normal <strong>http/https</strong> webpage in your browser, then click the OpenScrape icon.';
    setRunMessage('No supported http/https tab active.');
    await renderDataTable();
    updateRunButtons();
    return;
  }
  await autoInspectActiveTab();
}

async function tryAnotherTable(): Promise<void> {
  if (runLoopPromise || detectedCandidates.length <= 1 || !activeTab) return;
  candidateIndex = (candidateIndex + 1) % detectedCandidates.length;
  const candidate = detectedCandidates[candidateIndex];
  if (activeSession && activeSession.status !== 'running') {
    activeSession = null;
    renderSessionStats(null);
  }
  applyPreview(candidate, `Table ${candidateIndex + 1}/${detectedCandidates.length}`);
  setRunMessage(`Switched to table ${candidateIndex + 1} of ${detectedCandidates.length} (${candidate.itemCount} items).`);
  await browser.runtime.sendMessage({
    type: 'DASHBOARD_HIGHLIGHT_SELECTOR',
    tabId: activeTab.id,
    itemSelector: candidate.itemSelector
  });
}

async function startPicker(): Promise<void> {
  if (runLoopPromise) return;
  if (!activeTab) await refreshActiveTab();
  if (!activeTab) return;
  setConnectionStatus('connecting', 'Picking');
  setRunMessage('Click any repeating item/row on the webpage (Esc to cancel).');
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_START_PICKER', tabId: activeTab.id })) as DashboardStartPickerResponse;
  if (!response.ok) {
    setConnectionStatus('connected', 'Ready');
    setRunMessage(response.error);
    return;
  }
  setConnectionStatus('connected', 'Selected');
  if (activeSession && activeSession.status !== 'running') {
    activeSession = null;
    renderSessionStats(null);
  }
  detectedCandidates = [response.value.preview];
  candidateIndex = 0;
  applyPreview(response.value.preview, 'Custom pick');
  setRunMessage(`Selected ${response.value.preview.itemCount} matching items.`);
}

async function pickNextButton(): Promise<void> {
  if (runLoopPromise) return;
  if (!activeTab) await refreshActiveTab();
  if (!activeTab) return;
  setConnectionStatus('connecting', 'Locate Next');
  setRunMessage('Click the "Next" pagination button/link on the webpage (Esc to cancel).');
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_PICK_NEXT', tabId: activeTab.id })) as DashboardPickNextResponse;
  if (!response.ok) {
    setConnectionStatus('connected', 'Ready');
    setRunMessage(response.error);
    return;
  }
  setConnectionStatus('connected', 'Ready');
  nextSelectorInput.value = response.value.nextSelector;
  currentNextDna = response.value.nextDna;
  crawlMode.value = 'next-button';
  syncModeUi();
  setRunMessage(`Next button located with DNA (${response.value.nextSelector}). Click Start scraping to crawl pages.`);
}

function addField(): void {
  if (!currentPreview) {
    setRunMessage('Inspect or pick a table first before adding columns.');
    return;
  }
  draftFields.push({ id: uid(), name: `Column ${draftFields.length + 1}`, kind: 'text', selector: ':scope' });
  syncSessionFields();
  renderAdvancedFields();
  void renderDataTable();
}

function resetColumns(): void {
  if (originalFields.length === 0) return;
  draftFields = originalFields.map((f) => ({ ...f }));
  syncSessionFields();
  renderAdvancedFields();
  void renderDataTable();
  setRunMessage('Columns restored to detected defaults.');
}

async function refreshPreview(): Promise<void> {
  if (!activeTab || !currentPreview) {
    setRunMessage('Pick or inspect a page first.');
    return;
  }
  const response = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_PREVIEW_SELECTION',
    tabId: activeTab.id,
    itemSelector: currentPreview.itemSelector,
    itemDna: currentPreview.itemDna,
    fields: draftFields,
    maxRows: 50
  })) as DashboardPreviewSelectionResponse;
  if (!response.ok) {
    setRunMessage(`Preview refresh failed: ${response.error}`);
    return;
  }
  currentPreview = response.value.preview;
  await renderDataTable();
  setRunMessage(`Preview refreshed (${currentPreview.itemCount} items on page).`);
}

async function saveDraft(): Promise<void> {
  if (!currentPreview) {
    draftStatus.textContent = 'Select a table first.';
    return;
  }
  const draft: SessionDraft = {
    version: 1,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    sourceUrl: currentPreview.pageUrl,
    pageTitle: currentPreview.pageTitle,
    itemSelector: currentPreview.itemSelector,
    itemDna: currentPreview.itemDna,
    fields: draftFields,
    dedupeKeyFieldId: dedupeKeySelect.value || null,
    previewRows: currentPreview.rows
  };
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_SAVE_DRAFT', draft })) as DashboardSaveDraftResponse;
  if (!response.ok) {
    draftStatus.textContent = `Save failed: ${response.error}`;
    return;
  }
  draftStatus.textContent = `Saved at ${new Date().toLocaleTimeString()}`;
}

function getConfigFromUi(): SessionConfig | null {
  if (!currentPreview || draftFields.length === 0) {
    setRunMessage('No data selected. Refresh or click Pick element first.');
    return null;
  }
  const selectedMode = crawlMode.value as SessionConfig['mode'] | 'single-page';
  const mode = (selectedMode === 'single-page' ? 'url-range' : selectedMode) as SessionConfig['mode'];
  const config: SessionConfig = {
    mode,
    name: sessionName.value.trim() || (activeTab?.title?.slice(0, 40) || 'openscrape-run'),
    startUrl: currentPreview.pageUrl,
    urlTemplate: mode === 'url-range' ? (selectedMode === 'single-page' ? currentPreview.pageUrl : urlTemplateInput.value.trim()) : undefined,
    nextSelector: mode === 'next-button' ? nextSelectorInput.value.trim() : undefined,
    nextDna: mode === 'next-button' ? currentNextDna : undefined,
    itemSelector: currentPreview.itemSelector,
    itemDna: currentPreview.itemDna,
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
  if (mode === 'url-range' && !config.urlTemplate) {
    setRunMessage('URL template is required for URL-range mode.');
    return null;
  }
  if (mode === 'next-button' && !config.nextSelector) {
    setRunMessage('Click Locate "Next" or enter a Next selector in Advanced options.');
    return null;
  }
  return config;
}

function csvName(session: SessionState) {
  return `openscrape-${session.id}.csv`;
}
function jsonlName(session: SessionState) {
  return `openscrape-${session.id}.jsonl`;
}

async function ensureExportFiles(session: SessionState): Promise<void> {
  const csv = await readTextFile(csvName(session));
  if (csv == null) {
    const header = csvHeaderLine(session.config.fields);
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

async function extractCurrentPage(
  tabId: number,
  itemSelector: string,
  fields: FieldDef[],
  itemDna?: ContainerDna
): Promise<DashboardExtractPageResponse> {
  return (await browser.runtime.sendMessage({
    type: 'DASHBOARD_EXTRACT_PAGE',
    tabId,
    itemSelector,
    itemDna,
    fields
  })) as DashboardExtractPageResponse;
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
  await renderDataTable();
}

function shouldStopSession(): string | null {
  if (stopRequested) return 'stopped by user';
  if (pauseRequested) return 'paused by user';
  return null;
}

async function runUrlRange(session: SessionState, tabId: number): Promise<void> {
  const urls = expandUrlTemplate(session.config.urlTemplate || session.config.startUrl);
  const startIndex = Math.max(0, session.currentPageIndex);
  for (let i = startIndex; i < urls.length; i++) {
    const interrupt = shouldStopSession();
    if (interrupt) {
      session.status = pauseRequested ? 'paused' : 'stopped';
      session.lastError = interrupt;
      await persistSession(session);
      setRunMessage(pauseRequested ? 'Run paused.' : 'Run stopped.');
      return;
    }
    if (session.totals.pagesVisited >= session.config.config.maxPages) {
      session.status = 'done';
      session.finishedAt = nowIso();
      await persistSession(session);
      setRunMessage('Scrape completed.');
      return;
    }
    const url = urls[i];
    setRunMessage(urls.length === 1 ? `Extracting ${url}` : `Page ${i + 1}/${urls.length}: ${url}`);
    let attempt = 0;
    let success = false;
    while (attempt <= session.config.config.maxRetries && !success) {
      try {
        // Avoid reloading the current tab if we're already on the exact first target URL
        if (!(i === 0 && activeTab?.url === url)) {
          await navigateTo(tabId, url);
        }
        await waitForReady(tabId, session.config.config.timeoutMs);
        const extractionRes = await extractCurrentPage(tabId, session.config.itemSelector, session.config.fields, session.config.itemDna);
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
        session.lastError = `Attempt ${attempt}/${session.config.config.maxRetries + 1} failed: ${msg}`;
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
    if (i + 1 < urls.length && session.totals.pagesVisited < session.config.config.maxPages) {
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await sleep(session.config.config.delayMs + jitter);
    }
  }
  session.status = 'done';
  session.finishedAt = nowIso();
  session.lastError = undefined;
  await persistSession(session);
  setRunMessage(`Completed: ${session.totals.rowsSaved} rows saved.`);
}

async function extractWithRetry(
  session: SessionState,
  tabId: number
): Promise<Extract<DashboardExtractPageResponse, { ok: true }>['value']> {
  let attempt = 0;
  while (true) {
    try {
      await waitForReady(tabId, session.config.config.timeoutMs);
      const res = await extractCurrentPage(tabId, session.config.itemSelector, session.config.fields, session.config.itemDna);
      if (!res.ok) throw new Error(res.error);
      return res.value;
    } catch (error) {
      attempt++;
      const msg = error instanceof Error ? error.message : String(error);
      session.lastError = `Attempt ${attempt}/${session.config.config.maxRetries + 1} failed: ${msg}`;
      await persistSession(session);
      if (attempt > session.config.config.maxRetries) throw error;
      await sleep(session.config.config.delayMs + attempt * 500);
    }
  }
}

async function runNextButton(session: SessionState, tabId: number): Promise<void> {
  const nextSelector = session.config.nextSelector;
  if (!nextSelector) throw new Error('Missing next selector');
  let pageIndex = session.currentPageIndex || 0;
  let lastPageSig: string | null = null;
  let repeatCount = 0;

  while (session.totals.pagesVisited < session.config.config.maxPages) {
    const interrupt = shouldStopSession();
    if (interrupt) {
      session.status = pauseRequested ? 'paused' : 'stopped';
      session.lastError = interrupt;
      await persistSession(session);
      setRunMessage(pauseRequested ? 'Run paused.' : 'Run stopped.');
      return;
    }
    setRunMessage(`Extracting page ${pageIndex + 1} (Next button)...`);
    const extracted = await extractWithRetry(session, tabId);
    if (extracted.blocked) {
      session.status = 'error';
      session.lastError = `Blocked: ${extracted.blocked}`;
      await checkpoint(session, pageIndex, extracted.extraction.url);
      setRunMessage(session.lastError);
      return;
    }
    renderTab({ id: tabId, url: extracted.extraction.url, title: extracted.extraction.title });
    const firstRowSig = extracted.extraction.rows[0]
      ? rowFingerprint(extracted.extraction.rows[0], session.config.fields)
      : 'empty';
    const pageSig = `${extracted.extraction.url}::${extracted.extraction.rows.length}::${firstRowSig}`;
    if (pageSig === lastPageSig) {
      repeatCount++;
      if (repeatCount >= 2) {
        session.status = 'done';
        session.finishedAt = nowIso();
        await persistSession(session);
        setRunMessage(`Finished: ${session.totals.rowsSaved} rows across ${session.totals.pagesVisited} page(s).`);
        return;
      }
    } else {
      repeatCount = 0;
      lastPageSig = pageSig;
    }

    await processExtraction(session, pageIndex + 1, extracted.extraction.url, extracted.extraction.rows);
    session.totals.pagesVisited++;
    await checkpoint(session, pageIndex + 1, extracted.extraction.url);

    const interruptBeforeNext = shouldStopSession();
    if (interruptBeforeNext) {
      session.status = pauseRequested ? 'paused' : 'stopped';
      session.lastError = interruptBeforeNext;
      await persistSession(session);
      setRunMessage(pauseRequested ? 'Run paused.' : 'Run stopped.');
      return;
    }

    const nextRes = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_CLICK_NEXT',
      tabId,
      nextSelector,
      nextDna: session.config.nextDna,
      itemSelector: session.config.itemSelector,
      itemDna: session.config.itemDna,
      timeoutMs: session.config.config.timeoutMs
    })) as DashboardNextResponse;
    if (!nextRes.ok) throw new Error(nextRes.error);
    if (nextRes.value.blocked) {
      session.status = 'error';
      session.lastError = `Blocked: ${nextRes.value.blocked}`;
      await persistSession(session);
      setRunMessage(session.lastError);
      return;
    }
    if (!nextRes.value.changed) {
      session.status = 'done';
      session.finishedAt = nowIso();
      await persistSession(session);
      setRunMessage(`Finished: ${session.totals.rowsSaved} rows across ${session.totals.pagesVisited} page(s).`);
      return;
    }
    pageIndex++;
    const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
    await sleep(session.config.config.delayMs + jitter);
  }
  session.status = 'done';
  session.finishedAt = nowIso();
  await persistSession(session);
  setRunMessage('Reached max pages limit.');
}

async function runInfiniteScroll(session: SessionState, tabId: number): Promise<void> {
  let pageIndex = session.currentPageIndex || 0;
  let stagnantRounds = 0;
  while (session.totals.pagesVisited < session.config.config.maxPages) {
    const interrupt = shouldStopSession();
    if (interrupt) {
      session.status = pauseRequested ? 'paused' : 'stopped';
      session.lastError = interrupt;
      await persistSession(session);
      setRunMessage(pauseRequested ? 'Run paused.' : 'Run stopped.');
      return;
    }
    setRunMessage(`Scrolling batch ${pageIndex + 1}...`);
    const extracted = await extractWithRetry(session, tabId);
    if (extracted.blocked) {
      session.status = 'error';
      session.lastError = `Blocked: ${extracted.blocked}`;
      await checkpoint(session, pageIndex, extracted.extraction.url);
      setRunMessage(session.lastError);
      return;
    }
    const before = session.totals.rowsSaved;
    await processExtraction(session, pageIndex + 1, extracted.extraction.url, extracted.extraction.rows);
    const gained = session.totals.rowsSaved - before;
    session.totals.pagesVisited++;
    await checkpoint(session, pageIndex + 1, extracted.extraction.url);
    if (gained === 0) stagnantRounds++;
    else stagnantRounds = 0;
    if (stagnantRounds >= 3) {
      session.status = 'done';
      session.finishedAt = nowIso();
      await persistSession(session);
      setRunMessage(`Finished: ${session.totals.rowsSaved} rows collected.`);
      return;
    }

    const nextRes = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_SCROLL_NEXT',
      tabId,
      itemSelector: session.config.itemSelector,
      itemDna: session.config.itemDna,
      timeoutMs: session.config.config.timeoutMs
    })) as DashboardNextResponse;
    if (!nextRes.ok) throw new Error(nextRes.error);
    if (nextRes.value.blocked) {
      session.status = 'error';
      session.lastError = `Blocked: ${nextRes.value.blocked}`;
      await persistSession(session);
      setRunMessage(session.lastError);
      return;
    }
    if (!nextRes.value.changed) stagnantRounds++;
    pageIndex++;
    const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
    await sleep(session.config.config.delayMs + jitter);
  }
  session.status = 'done';
  session.finishedAt = nowIso();
  await persistSession(session);
  setRunMessage('Reached max scroll batches limit.');
}

async function startOrResumeRun(): Promise<void> {
  if (runLoopPromise) {
    setRunMessage('A run is already in progress.');
    return;
  }
  if (!activeTab) await refreshActiveTab();
  if (!activeTab) {
    setRunMessage('Open a supported http/https tab first.');
    return;
  }

  pauseRequested = false;
  stopRequested = false;

  if (activeSession && activeSession.status === 'paused' && sessionMatchesCurrentSelection(activeSession)) {
    syncSessionFields();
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
  setRunMessage('Scraping started...');
  setConnectionStatus('connecting', 'Scraping');
  startElapsedTimer();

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
      setConnectionStatus('error', 'Error');
    } finally {
      stopElapsedTimer();
      runLoopPromise = null;
      if (session.status !== 'error') setConnectionStatus('connected', 'Ready');
      renderSessionStats(session);
      await renderDataTable();
    }
  })();
  updateRunButtons();
  await runLoopPromise;
}

function pauseRun(): void {
  if (!activeSession || activeSession.status !== 'running') {
    setRunMessage('No running session to pause.');
    return;
  }
  pauseRequested = true;
  setRunMessage('Pausing after current step...');
}

function stopRun(): void {
  if (!activeSession || activeSession.status !== 'running') {
    setRunMessage('No running session to stop.');
    return;
  }
  stopRequested = true;
  setRunMessage('Stopping after current step...');
}

async function getExportPayload(): Promise<{ rows: StoredRow[]; fields: FieldDef[]; filenameBase: string } | null> {
  if (activeSession && sessionMatchesCurrentSelection(activeSession) && activeSession.totals.rowsSaved > 0) {
    const rows = await getAllSessionRows(activeSession.id);
    const fields = draftFields.length > 0 ? draftFields : activeSession.config.fields;
    return { rows, fields, filenameBase: makeExportName(activeSession, 'tmp').replace(/\.tmp$/, '') };
  }

  if (!currentPreview || draftFields.length === 0) {
    setRunMessage('Nothing to export yet. Inspect or select a table first.');
    return null;
  }

  let rawRows = currentPreview.rows;
  let sourceUrl = currentPreview.pageUrl;
  if (activeTab) {
    const res = await extractCurrentPage(activeTab.id, currentPreview.itemSelector, draftFields, currentPreview.itemDna);
    if (res.ok) {
      rawRows = res.value.extraction.rows;
      sourceUrl = res.value.extraction.url;
    }
  }

  const ts = nowIso();
  const rows: StoredRow[] = rawRows.map((data, idx) => ({
    sessionId: 'preview',
    pageIndex: 1,
    sourceUrl,
    fingerprint: String(idx),
    dedupeKey: null,
    data,
    createdAt: ts
  }));
  const slug = (activeTab?.title || 'openscrape').replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40) || 'openscrape';
  return { rows, fields: draftFields, filenameBase: slug };
}

async function exportCsv(): Promise<void> {
  const payload = await getExportPayload();
  if (!payload) return;
  downloadBlob(
    `${payload.filenameBase}.csv`,
    new Blob([rowsToCsv(payload.rows, payload.fields)], { type: 'text/csv;charset=utf-8' })
  );
  setRunMessage(`Exported CSV (${payload.rows.length} rows).`);
}

async function exportJsonl(): Promise<void> {
  const payload = await getExportPayload();
  if (!payload) return;
  downloadBlob(
    `${payload.filenameBase}.jsonl`,
    new Blob([rowsToJsonl(payload.rows, payload.fields)], { type: 'application/x-ndjson;charset=utf-8' })
  );
  setRunMessage(`Exported JSONL (${payload.rows.length} rows).`);
}

async function exportXlsx(): Promise<void> {
  const payload = await getExportPayload();
  if (!payload) return;
  const { rows, fields, filenameBase } = payload;
  const esc = (v: string) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const header = ['sourceUrl', ...fields.map((f) => f.name)];
  const table =
    '<table><thead><tr>' +
    header.map((h) => `<th>${esc(h)}</th>`).join('') +
    '</tr></thead><tbody>' +
    rows.map((r) => '<tr>' + [r.sourceUrl, ...fields.map((f) => r.data[f.id] ?? '')].map((v) => `<td>${esc(v)}</td>`).join('') + '</tr>').join('') +
    '</tbody></table>';
  const html = `<!doctype html><html><head><meta charset="UTF-8"></head><body>${table}</body></html>`;
  downloadBlob(`${filenameBase}.xls`, new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8' }));
  setRunMessage(`Exported Excel (.xls) (${rows.length} rows).`);
}

async function copyAll(): Promise<void> {
  const payload = await getExportPayload();
  if (!payload) return;
  const { rows, fields } = payload;
  const cleanCell = (v: string) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
  const lines = [
    fields.map((f) => cleanCell(f.name)).join('\t'),
    ...rows.map((r) => fields.map((f) => cleanCell(r.data[f.id] ?? '')).join('\t'))
  ];
  await navigator.clipboard.writeText(lines.join('\n'));
  setRunMessage(`Copied ${rows.length} rows to clipboard.`);
}

function syncModeUi(): void {
  const mode = crawlMode.value;
  urlTemplateWrap.style.display = mode === 'url-range' ? '' : 'none';
  nextSelectorWrap.style.display = mode === 'next-button' ? '' : 'none';
}

function toggleAdvanced(): void {
  advancedOpen = !advancedOpen;
  advancedPanel.style.display = advancedOpen ? '' : 'none';
  advancedToggleBtn.setAttribute('aria-expanded', String(advancedOpen));
}

async function restorePausedSessionIfMatching(): Promise<void> {
  const sessions = await getAllSessions();
  if (sessions.length === 0) return;
  const session = sessions[0];
  if (session.status === 'running') {
    session.status = 'paused';
    session.lastError = session.lastError || 'Interrupted; ready to resume.';
    await putSession(session);
  }
  if (session.status !== 'paused') return;
  if (currentPreview && sessionMatchesCurrentSelection(session)) {
    activeSession = session;
    renderSessionStats(session);
    crawlMode.value = session.config.mode;
    sessionName.value = session.config.name;
    urlTemplateInput.value = session.config.urlTemplate ?? session.config.startUrl;
    nextSelectorInput.value = session.config.nextSelector ?? '';
    currentNextDna = session.config.nextDna;
    delayMsInput.value = String(session.config.config.delayMs);
    jitterMsInput.value = String(session.config.config.jitterMs);
    timeoutMsInput.value = String(session.config.config.timeoutMs);
    maxRetriesInput.value = String(session.config.config.maxRetries);
    if (session.config.config.maxPages > 1) {
      maxPagesInput.value = String(session.config.config.maxPages);
    }
    syncModeUi();
    await renderDataTable();
    setRunMessage(`Paused run found (${session.totals.rowsSaved} rows). Click Resume to continue.`);
  }
}

startRunBtn.addEventListener('click', () => void startOrResumeRun());
pauseRunBtn.addEventListener('click', pauseRun);
stopRunBtn.addEventListener('click', stopRun);
tryAnotherBtn.addEventListener('click', () => void tryAnotherTable());
startPickerBtn.addEventListener('click', () => void startPicker());
pickNextBtn.addEventListener('click', () => void pickNextButton());
advancedToggleBtn.addEventListener('click', toggleAdvanced);

refreshPreviewBtn.addEventListener('click', () => void refreshPreview());
addFieldBtn.addEventListener('click', addField);
resetColumnsBtn.addEventListener('click', resetColumns);
saveDraftBtn.addEventListener('click', () => void saveDraft());
exportCsvBtn.addEventListener('click', () => void exportCsv());
exportXlsxBtn.addEventListener('click', () => void exportXlsx());
exportJsonlBtn.addEventListener('click', () => void exportJsonl());
copyAllBtn.addEventListener('click', () => void copyAll());
crawlMode.addEventListener('change', syncModeUi);
nextSelectorInput.addEventListener('input', () => {
  currentNextDna = undefined;
});

browser.runtime.onMessage.addListener((msg: unknown) => {
  if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'DASHBOARD_REFRESH_REQUEST') {
    if (!runLoopPromise) void refreshActiveTab();
  }
});

syncModeUi();
updateRunButtons();
void (async () => {
  await refreshActiveTab();
  await restorePausedSessionIfMatching();
})();
