import './style.css';
import type {
  DashboardGetActiveTabResponse,
  DashboardOpenTabResponse,
  DashboardPingTabResponse
} from '../../shared/protocol';
import type { ConnectionStatus, TargetTab } from '../../shared/types';

const BENCHMARK_URL = 'https://ratings.com.bd/hospital/page/1';

const statusPill = mustGet<HTMLDivElement>('status-pill');
const tabTitle = mustGet<HTMLElement>('tab-title');
const tabUrl = mustGet<HTMLElement>('tab-url');
const tabIdEl = mustGet<HTMLElement>('tab-id');
const pingResult = mustGet<HTMLPreElement>('ping-result');
const sessionStatus = mustGet<HTMLElement>('session-status');
const refreshBtn = mustGet<HTMLButtonElement>('refresh-tab');
const pingBtn = mustGet<HTMLButtonElement>('ping-tab');
const openBenchmarkBtn = mustGet<HTMLButtonElement>('open-benchmark');

let activeTab: TargetTab | null = null;

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

function setStatus(status: ConnectionStatus, label?: string): void {
  statusPill.className = `pill pill-${status}`;
  statusPill.textContent = label ?? status.charAt(0).toUpperCase() + status.slice(1);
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

async function refreshActiveTab(): Promise<void> {
  setStatus('connecting', 'Checking tab');
  const response = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_GET_ACTIVE_TAB'
  })) as DashboardGetActiveTabResponse;

  if (!response.ok) {
    setStatus('error', 'Error');
    showResult(`Failed to get active tab: ${response.error}`);
    renderTab(null);
    return;
  }

  renderTab(response.value.tab);
  if (!response.value.tab) {
    setStatus('idle', 'No tab');
    showResult('No active tab found. Open a normal web page and click refresh.');
    return;
  }

  setStatus('idle', 'Tab ready');
  showResult({ activeTab: response.value.tab });
}

async function pingActiveTab(): Promise<void> {
  if (!activeTab) {
    await refreshActiveTab();
  }
  if (!activeTab) return;

  setStatus('connecting', 'Pinging');
  const response = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_PING_TAB',
    tabId: activeTab.id
  })) as DashboardPingTabResponse;

  if (!response.ok) {
    setStatus('error', 'Disconnected');
    showResult({
      ok: false,
      tabId: activeTab.id,
      error: response.error,
      hint: 'Open a normal http/https page and ensure the extension is reloaded after build.'
    });
    return;
  }

  setStatus('connected', 'Connected');
  showResult({ tabId: activeTab.id, result: response.value.result });
}

async function openBenchmarkPage(): Promise<void> {
  const response = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_OPEN_TAB',
    url: BENCHMARK_URL
  })) as DashboardOpenTabResponse;

  if (!response.ok) {
    setStatus('error', 'Error');
    showResult(`Failed to open benchmark page: ${response.error}`);
    return;
  }

  renderTab(response.value.tab);
  setStatus('idle', 'Tab ready');
  showResult({
    opened: response.value.tab,
    note: 'Wait for page load, then click Ping content script.'
  });
}

refreshBtn.addEventListener('click', () => void refreshActiveTab());
pingBtn.addEventListener('click', () => void pingActiveTab());
openBenchmarkBtn.addEventListener('click', () => void openBenchmarkPage());

void refreshActiveTab();
