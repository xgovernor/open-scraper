import './style.css';
import type {
  DashboardGetActiveTabResponse,
  DashboardGetDraftResponse,
  DashboardOpenTabResponse,
  DashboardPingTabResponse,
  DashboardSaveDraftResponse,
  DashboardStartPickerResponse
} from '../../shared/protocol';
import type { ConnectionStatus, FieldDef, FieldKind, SelectionPreview, SessionDraft, TargetTab } from '../../shared/types';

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

let activeTab: TargetTab | null = null;
let currentPreview: SelectionPreview | null = null;
let draftFields: FieldDef[] = [];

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

function setSessionStatus(status: string): void {
  sessionStatus.textContent = status;
}

function renderTab(tab: TargetTab | null): void {
  activeTab = tab;
  tabTitle.textContent = tab?.title ?? '-';
  tabUrl.textContent = tab?.url ?? '-';
  tabIdEl.textContent = tab ? String(tab.id) : '-';
}

function showResult(value: unknown): void {
  pingResult.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function uid(): string {
  return `field_${Math.random().toString(36).slice(2, 8)}`;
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

function renderFields(): void {
  fieldsBody.innerHTML = '';
  draftFields.forEach((field, index) => {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    const nameInput = document.createElement('input');
    nameInput.className = 'input';
    nameInput.value = field.name;
    nameInput.addEventListener('input', () => {
      field.name = nameInput.value;
      renderDedupeOptions();
      renderPreviewTable();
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
      renderPreviewTable();
    });
    kindTd.appendChild(kindSelect);

    const selTd = document.createElement('td');
    const selInput = document.createElement('input');
    selInput.className = 'input input-mono';
    selInput.value = field.selector;
    selInput.addEventListener('input', () => {
      field.selector = selInput.value;
    });
    selTd.appendChild(selInput);

    const attrTd = document.createElement('td');
    const attrInput = document.createElement('input');
    attrInput.className = 'input';
    attrInput.placeholder = field.kind === 'attribute' ? 'alt/title' : '';
    attrInput.value = field.attribute ?? '';
    attrInput.addEventListener('input', () => {
      field.attribute = attrInput.value || undefined;
    });
    attrTd.appendChild(attrInput);

    const actionsTd = document.createElement('td');
    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn btn-small';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => {
      draftFields.splice(index, 1);
      renderFields();
      renderPreviewTable();
    });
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
  for (const field of draftFields) {
    const th = document.createElement('th');
    th.textContent = field.name || field.id;
    headRow.appendChild(th);
  }
  previewHead.appendChild(headRow);

  for (const row of currentPreview.rows.slice(0, 10)) {
    const tr = document.createElement('tr');
    for (const field of draftFields) {
      const td = document.createElement('td');
      td.textContent = row[field.id] ?? '';
      td.title = td.textContent;
      tr.appendChild(td);
    }
    previewBody.appendChild(tr);
  }
}

function applyPreview(preview: SelectionPreview): void {
  currentPreview = preview;
  draftFields = preview.fields.map((f) => ({ ...f }));
  selectionSource.textContent = preview.pageTitle || preview.pageUrl;
  selectionSelector.textContent = preview.itemSelector;
  selectionCount.textContent = String(preview.itemCount);
  setSessionStatus('ready');
  renderFields();
  renderPreviewTable();
}

async function refreshActiveTab(): Promise<void> {
  setConnectionStatus('connecting', 'Checking tab');
  const response = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_GET_ACTIVE_TAB'
  })) as DashboardGetActiveTabResponse;

  if (!response.ok) {
    setConnectionStatus('error', 'Error');
    showResult(`Failed to get active tab: ${response.error}`);
    renderTab(null);
    return;
  }

  renderTab(response.value.tab);
  if (!response.value.tab) {
    setConnectionStatus('idle', 'No supported tab');
    showResult('No active supported tab found. Open a normal http/https page and click refresh.');
    return;
  }

  setConnectionStatus('idle', 'Tab ready');
  showResult({ activeTab: response.value.tab });
}

async function pingActiveTab(): Promise<void> {
  if (!activeTab) await refreshActiveTab();
  if (!activeTab) return;

  setConnectionStatus('connecting', 'Pinging');
  const response = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_PING_TAB',
    tabId: activeTab.id
  })) as DashboardPingTabResponse;

  if (!response.ok) {
    setConnectionStatus('error', 'Disconnected');
    showResult({
      ok: false,
      tabId: activeTab.id,
      error: response.error,
      hint: 'Open a normal http/https page and ensure the extension is reloaded after build.'
    });
    return;
  }

  setConnectionStatus('connected', 'Connected');
  showResult({ tabId: activeTab.id, result: response.value.result });
}

async function openBenchmarkPage(): Promise<void> {
  const response = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_OPEN_TAB',
    url: BENCHMARK_URL
  })) as DashboardOpenTabResponse;

  if (!response.ok) {
    setConnectionStatus('error', 'Error');
    showResult(`Failed to open benchmark page: ${response.error}`);
    return;
  }

  renderTab(response.value.tab);
  setConnectionStatus('idle', 'Tab ready');
  showResult({ opened: response.value.tab, note: 'Wait for page load, then click Ping content script.' });
}

async function startPicker(): Promise<void> {
  if (!activeTab) await refreshActiveTab();
  if (!activeTab) return;
  setConnectionStatus('connecting', 'Picking');
  showResult('Picker active on the page. Hover a row/card and click to select (Esc to cancel).');

  const response = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_START_PICKER',
    tabId: activeTab.id
  })) as DashboardStartPickerResponse;

  if (!response.ok) {
    setConnectionStatus('error', 'Picker error');
    showResult({ ok: false, error: response.error });
    return;
  }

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
  if (!activeTab || !currentPreview) {
    draftStatus.textContent = 'Pick an item on a connected tab first.';
    return;
  }
  const response = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_PREVIEW_SELECTION',
    tabId: activeTab.id,
    itemSelector: currentPreview.itemSelector,
    fields: draftFields
  })) as { ok: boolean; value?: { preview: SelectionPreview }; error?: string };
  if (!response.ok || !response.value) {
    draftStatus.textContent = `Preview refresh failed: ${response.error ?? 'unknown error'}`;
    return;
  }
  currentPreview = response.value.preview;
  selectionCount.textContent = String(currentPreview.itemCount);
  renderPreviewTable();
  draftStatus.textContent = 'Preview refreshed from page.';
}

async function saveDraft(): Promise<void> {
  if (!currentPreview) {
    draftStatus.textContent = 'Pick a repeating item first.';
    return;
  }
  const draft: SessionDraft = {
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sourceUrl: currentPreview.pageUrl,
    pageTitle: currentPreview.pageTitle,
    itemSelector: currentPreview.itemSelector,
    fields: draftFields,
    dedupeKeyFieldId: dedupeKeySelect.value || null,
    previewRows: currentPreview.rows
  };
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_SAVE_DRAFT', draft })) as DashboardSaveDraftResponse;
  if (!response.ok) {
    draftStatus.textContent = `Save failed: ${response.error}`;
    return;
  }
  draftStatus.textContent = `Draft saved at ${new Date().toLocaleTimeString()} (${draftFields.length} fields).`;
}

async function loadDraft(): Promise<void> {
  const response = (await browser.runtime.sendMessage({ type: 'DASHBOARD_GET_DRAFT' })) as DashboardGetDraftResponse;
  if (!response.ok || !response.value.draft) return;
  const draft = response.value.draft;
  currentPreview = {
    itemSelector: draft.itemSelector,
    itemCount: draft.previewRows.length,
    fields: draft.fields,
    rows: draft.previewRows,
    pageUrl: draft.sourceUrl,
    pageTitle: draft.pageTitle
  };
  draftFields = draft.fields.map((f) => ({ ...f }));
  selectionSource.textContent = draft.pageTitle || draft.sourceUrl;
  selectionSelector.textContent = draft.itemSelector;
  selectionCount.textContent = String(draft.previewRows.length);
  dedupeKeySelect.value = draft.dedupeKeyFieldId ?? '';
  renderFields();
  renderPreviewTable();
  if (draft.dedupeKeyFieldId) dedupeKeySelect.value = draft.dedupeKeyFieldId;
  draftStatus.textContent = `Loaded saved draft (${draft.fields.length} fields).`;
  setSessionStatus('ready');
}

refreshBtn.addEventListener('click', () => void refreshActiveTab());
pingBtn.addEventListener('click', () => void pingActiveTab());
openBenchmarkBtn.addEventListener('click', () => void openBenchmarkPage());
startPickerBtn.addEventListener('click', () => void startPicker());
addFieldBtn.addEventListener('click', addField);
refreshPreviewBtn.addEventListener('click', () => void refreshPreview());
saveDraftBtn.addEventListener('click', () => void saveDraft());

setSessionStatus('idle');
void refreshActiveTab();
void loadDraft();
