import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  downloadBuiltInAiModel,
  probeBuiltInAiAvailability,
  type BuiltInAiAvailability
} from '../../core/built-in-ai';
import type { DashboardGetSettingsResponse } from '../../shared/protocol';
import type { ExtensionSettings } from '../../shared/types';

type Theme = 'light' | 'dark';

interface StepItem {
  num: string;
  title: string;
  text: string;
}

interface FeatureRow {
  label: string;
  summary: string;
  details: string;
}

const STEPS: StepItem[] = [
  {
    num: '01',
    title: 'Pin to toolbar',
    text: 'Open the extensions menu and pin OpenScrape for one-click access on any tab.'
  },
  {
    num: '02',
    title: 'Click on any page',
    text: 'Auto-detect tables, lists, or embedded app data—or pick elements visually.'
  },
  {
    num: '03',
    title: 'Clean and export',
    text: 'Scrape across pages or detail links, clean rows inline, and export to CSV, Excel, or JSONL.'
  }
];

const FEATURES: FeatureRow[] = [
  {
    label: 'Detection & picking',
    summary: 'Tables, card grids, Shadow DOM, iframes, and embedded app JSON.',
    details: 'Cycle detected tables, pick elements visually with self-healing Element DNA, run pre-extract clicks or waits, and automatically skip ad or analytics iframes.'
  },
  {
    label: 'Multi-page & queues',
    summary: 'Next button, Load more, infinite scroll, and URL lists.',
    details: 'Capture recycled virtualized feeds, crawl numbered URL ranges, discover links from sitemaps or RSS, or import .txt/.csv lists with up to 5 parallel workers.'
  },
  {
    label: 'Details mode',
    summary: 'Follow collected links to enrich rows from each detail page.',
    details: 'Auto-sample linked pages using JSON-LD, Microdata, meta tags, label-value pairs, and Readability—with fast HTML fetch, SPA tab fallback, and heavy asset blocking.'
  },
  {
    label: 'Transforms & cleaning',
    summary: 'Clean, split, filter, and deduplicate directly in the grid.',
    details: 'Chain trim, international number/currency parsing, email, country-aware phone formatting, natural-language dates, regex, URL resolution, and multi-column splits with export parity.'
  },
  {
    label: 'Recipes & datasets',
    summary: 'Reuse site setups and return to past runs anytime.',
    details: 'Save domain or URL-pattern recipes with JSON import/export. Reopen saved local datasets in the grid, check storage size, export CSV/Excel/JSONL, or resume paused jobs.'
  }
];

const PRIVACY_ITEMS: { title: string; text: string }[] = [
  {
    title: '100% local storage',
    text: 'Datasets, recipes, and optional JSON logs stay in IndexedDB and OPFS—no accounts or analytics.'
  },
  {
    title: 'Least-privilege access',
    text: 'Reads only active tabs or origins you approve. Review or revoke site access anytime in Settings → Data & Access.'
  },
  {
    title: 'Safe, isolated crawls',
    text: 'Stop automatically on CAPTCHAs or 403/429 blocks, scrape cookie-free with Incognito sandbox mode, and switch between English and Bengali.'
  }
];

function getSystemTheme(): Theme {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function getAiStatusLabel(
  status: BuiltInAiAvailability | 'checking',
  isDownloading: boolean,
  progress: number | null
): string {
  if (isDownloading) return `Downloading Gemini Nano (${progress ?? 0}%)`;
  switch (status) {
    case 'checking':
      return 'Checking browser support…';
    case 'available':
      return 'Ready on this browser';
    case 'downloadable':
      return 'Supported — model download needed';
    case 'downloading':
      return 'Download in progress in Chrome';
    case 'unavailable':
      return 'Unavailable in this browser (Chrome desktop required)';
  }
}

export const Landing: React.FC = () => {
  const [theme, setTheme] = useState<Theme>(getSystemTheme);
  const [aiStatus, setAiStatus] = useState<BuiltInAiAvailability | 'checking'>('checking');
  const [isAiDownloading, setIsAiDownloading] = useState(false);
  const [aiProgress, setAiProgress] = useState<number | null>(null);
  const settingsRef = useRef<ExtensionSettings | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (typeof browser === 'undefined' || !browser.runtime?.sendMessage) return;
        const res = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_GET_SETTINGS'
        })) as DashboardGetSettingsResponse | undefined;
        if (cancelled || !res?.ok) return;
        const loaded = res.value.settings;
        settingsRef.current = loaded;
        if (loaded.theme === 'dark' || loaded.theme === 'light') {
          setTheme(loaded.theme);
        }
      } catch {
        // Fallback silently to system theme when opened outside extension context.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshAiAvailability = useCallback(async () => {
    setAiStatus('checking');
    const next = await probeBuiltInAiAvailability();
    setAiStatus(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void probeBuiltInAiAvailability().then((status) => {
      if (!cancelled) setAiStatus(status);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleDownloadAi = async () => {
    if (isAiDownloading) return;
    setIsAiDownloading(true);
    setAiProgress(0);
    try {
      const next = await downloadBuiltInAiModel((pct) => {
        setAiProgress(pct);
      });
      setAiStatus(next);
    } finally {
      setIsAiDownloading(false);
      setAiProgress(null);
    }
  };

  const handleToggleTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (settingsRef.current && typeof browser !== 'undefined' && browser.runtime?.sendMessage) {
      const updated: ExtensionSettings = { ...settingsRef.current, theme: next };
      settingsRef.current = updated;
      void browser.runtime
        .sendMessage({ type: 'DASHBOARD_SAVE_SETTINGS', settings: updated })
        .catch(() => {});
    }
  };

  const handleOpenDashboard = async () => {
    try {
      if (typeof browser !== 'undefined' && browser.runtime?.getURL) {
        const url = browser.runtime.getURL('/dashboard.html');
        if (browser.tabs?.create) {
          await browser.tabs.create({ url });
          return;
        }
        window.location.assign(url);
        return;
      }
    } catch {
      // Fallback below.
    }
    window.location.assign('/dashboard.html');
  };

  return (
    <div className="shell">
      <header className="topbar">
        <a href="#top" className="brand">
          <img
            className="brand-mark"
            src="/icon/48.png"
            width={22}
            height={22}
            alt=""
            aria-hidden="true"
          />
          <span className="brand-name">OpenScrape</span>
        </a>

        <nav className="topnav" aria-label="Page sections">
          <a href="#start" className="topnav-link">Quick start</a>
          <a href="#features" className="topnav-link">Features</a>
          <a href="#ai" className="topnav-link">Local AI</a>
          <a href="#privacy" className="topnav-link">Privacy</a>
        </nav>

        <button
          type="button"
          className="theme-btn"
          onClick={handleToggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2.5M12 19.5V22M4.22 4.22l1.77 1.77M17.01 17.01l1.77 1.77M2 12h2.5M19.5 12H22M4.22 19.78l1.77-1.77M17.01 6.99l1.77-1.77" />
            </svg>
          ) : (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12.79A9 9 0 1 1 11.21 3c.2 0 .4 0 .6.02A7 7 0 0 0 21 12.17c0 .21.01.41 0 .62Z" />
            </svg>
          )}
        </button>
      </header>

      <main id="top" className="main">
        {/* Hero */}
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <h1 id="hero-title">Turn web pages into clean tables.</h1>
            <p className="lede">
              Local-first scraper for tables, lists, and detail pages—with inline cleaning, reusable site recipes, and optional on-device Chrome AI.
            </p>
            <div className="actions">
              <button type="button" className="btn-primary" onClick={handleOpenDashboard}>
                Open dashboard
              </button>
              <span className="action-note">Chrome &amp; Firefox · Nothing leaves your browser</span>
            </div>
          </div>

          <figure className="toolbar-diagram" aria-label="Pin OpenScrape from the browser extensions toolbar menu">
            <svg viewBox="0 0 320 148" fill="none" role="img" aria-hidden="true">
              <rect x="0.75" y="0.75" width="318.5" height="44.5" rx="9.25" className="svg-surface" strokeWidth="1.5" />
              <rect x="14" y="12" width="194" height="22" rx="6" className="svg-subtle" />
              <line x1="26" y1="23" x2="112" y2="23" className="svg-muted-stroke" strokeWidth="2" strokeLinecap="round" />

              <rect x="220" y="10" width="26" height="26" rx="6" className="svg-accent-soft" />
              <image href="/icon/32.png" x="225" y="15" width="16" height="16" />

              <rect x="254" y="10" width="26" height="26" rx="6" className="svg-subtle" />
              <path
                d="M265 17.5a1.5 1.5 0 1 1 3 0v1h2a1 1 0 0 1 1 1v2h1a1.5 1.5 0 1 1 0 3h-1v2a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-2h1a1.5 1.5 0 1 0 0-3h-1v-2a1 1 0 0 1 1-1h2v-1Z"
                className="svg-muted-stroke"
                strokeWidth="1.35"
                strokeLinejoin="round"
              />

              <circle cx="295" cy="18" r="1.25" className="svg-muted-fill" />
              <circle cx="295" cy="23" r="1.25" className="svg-muted-fill" />
              <circle cx="295" cy="28" r="1.25" className="svg-muted-fill" />

              <path d="M267 46v10" className="svg-line-stroke" strokeWidth="1.25" strokeDasharray="2.5 2.5" />

              <rect x="116" y="56" width="188" height="84" rx="9" className="svg-surface" strokeWidth="1.5" />
              <text x="132" y="77" className="svg-label">Extensions</text>
              <line x1="117" y1="88" x2="303" y2="88" className="svg-line-stroke" strokeWidth="1" />

              <rect x="125" y="96" width="170" height="34" rx="6" className="svg-accent-soft" />
              <image href="/icon/32.png" x="133" y="105" width="16" height="16" />
              <text x="157" y="117" className="svg-ink-text">OpenScrape</text>

              <path
                d="M274.5 107.5h7M276 107.5v3.5l-2 2.5h8l-2-2.5v-3.5M278 113.5v4.5"
                className="svg-accent-stroke"
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </figure>
        </section>

        <hr className="divider" />

        {/* Quick Start */}
        <section id="start" className="section" aria-label="Quick start steps">
          <ol className="steps">
            {STEPS.map((step) => (
              <li key={step.num} className="step">
                <span className="step-num">{step.num}</span>
                <h2 className="step-title">{step.title}</h2>
                <p className="step-text">{step.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <hr className="divider" />

        {/* Capabilities List — Clean Hairline Rows, Zero Card Clutter */}
        <section id="features" className="section" aria-labelledby="features-heading">
          <div className="section-intro">
            <h2 id="features-heading" className="section-heading">Everything built in</h2>
            <p className="section-sub">
              From single-page tables to multi-page detail crawls, cleaning, and repeatable recipes.
            </p>
          </div>

          <dl className="feature-list">
            {FEATURES.map((item) => (
              <div key={item.label} className="feature-row">
                <dt className="feature-label">{item.label}</dt>
                <dd className="feature-copy">
                  <strong className="feature-summary">{item.summary}</strong>{' '}
                  <span className="feature-details">{item.details}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <hr className="divider" />

        {/* Local Built-in AI Spotlight */}
        <section id="ai" className="section" aria-labelledby="ai-heading">
          <div className="ai-spotlight">
            <div className="ai-copy">
              <h2 id="ai-heading" className="section-heading">On-device Chrome AI</h2>
              <p className="ai-desc">
                In Details mode, OpenScrape can use Chrome’s built-in Gemini Nano model as an opt-in fallback whenever structured extractors leave a column empty. It reads cleaned page text locally with a strict JSON schema, never fabricates missing fields, and requires no API keys or cloud calls.
              </p>
              <ol className="ai-inline-steps">
                <li>Use Chrome desktop with Prompt API support (enable <code>chrome://flags/#prompt-api-for-gemini-nano</code> if needed).</li>
                <li>Turn on <strong>Chrome Built-in AI detail fallback</strong> in <strong>Settings → Local AI</strong> or Details mode options.</li>
                <li>Download Gemini Nano once below or in Settings. Firefox and other browsers skip AI silently.</li>
              </ol>
            </div>

            <div className="ai-status-box">
              <div className="ai-status-meta">Browser status · Prompt API</div>
              <div className="ai-status-value">{getAiStatusLabel(aiStatus, isAiDownloading, aiProgress)}</div>

              {isAiDownloading && (
                <progress
                  className="progress-bar"
                  value={aiProgress ?? 0}
                  max={100}
                  aria-label="Gemini Nano download progress"
                />
              )}

              <div className="ai-status-actions">
                {(aiStatus === 'downloadable' || isAiDownloading) && (
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={isAiDownloading}
                    onClick={() => void handleDownloadAi()}
                  >
                    {isAiDownloading
                      ? `Downloading (${aiProgress ?? 0}%)`
                      : 'Download Gemini Nano'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={isAiDownloading}
                  onClick={() => void refreshAiAvailability()}
                >
                  Check status
                </button>
              </div>
            </div>
          </div>
        </section>

        <hr className="divider" />

        {/* Privacy & Controls */}
        <section id="privacy" className="section" aria-labelledby="privacy-heading">
          <div className="section-intro">
            <h2 id="privacy-heading" className="section-heading">Private by default</h2>
            <p className="section-sub">
              Manage General, Appearance, Scraping, Local AI, Export, Logs, and Data &amp; Access preferences directly from the Settings sidebar.
            </p>
          </div>

          <div className="privacy-grid">
            {PRIVACY_ITEMS.map((item) => (
              <div key={item.title} className="privacy-item">
                <h3 className="step-title">{item.title}</h3>
                <p className="step-text">{item.text}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="footer">
        <span className="footer-note">OpenScrape · Local-first web scraping</span>
        <button type="button" className="btn-secondary btn-sm" onClick={handleOpenDashboard}>
          Open dashboard
        </button>
      </footer>
    </div>
  );
};
