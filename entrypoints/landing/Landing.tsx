import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  downloadBuiltInAiModel,
  probeBuiltInAiAvailability,
  type BuiltInAiAvailability
} from '../../core/built-in-ai';
import type { DashboardGetSettingsResponse } from '../../shared/protocol';
import type { ExtensionSettings } from '../../shared/types';

type Theme = 'light' | 'dark';
type ScrapingTabId = 'detection' | 'pagination' | 'details';

interface StepItem {
  num: string;
  title: string;
  text: string;
}

interface CapabilityItem {
  title: string;
  meta: string;
  body: string;
}

interface ScrapingTab {
  id: ScrapingTabId;
  label: string;
  lead: string;
  items: CapabilityItem[];
}

const QUICK_START_STEPS: StepItem[] = [
  {
    num: '01',
    title: 'Pin to toolbar',
    text: 'Open the browser extensions menu and pin OpenScrape so you can launch it on any webpage tab with one click.'
  },
  {
    num: '02',
    title: 'Inspect or pick data',
    text: 'Open a page with a table, catalog, or list and click OpenScrape. It auto-detects repeating rows, or lets you pick elements visually.'
  },
  {
    num: '03',
    title: 'Run, clean, and export',
    text: 'Collect across pages or linked detail pages, apply column transforms and deduplication inline, then save to CSV, Excel, or JSONL.'
  }
];

const SCRAPING_TABS: ScrapingTab[] = [
  {
    id: 'detection',
    label: 'Detection & Pre-Actions',
    lead: 'OpenScrape inspects the live DOM, Shadow DOM, iframes, and embedded framework payloads to build a clean table automatically.',
    items: [
      {
        title: 'Tables, lists, Shadow DOM & app JSON',
        meta: 'Auto-detect · Try another table · Pick element',
        body: 'Detects standard HTML tables, repeating card layouts, Shadow DOM components, and embedded framework state (__NEXT_DATA__, Nuxt, Remix, SvelteKit). Use Try another table to cycle ranked candidates or Pick element to click any row directly.'
      },
      {
        title: 'Element DNA self-healing selectors',
        meta: 'Resilient selectors · Stable across layout edits',
        body: 'Alongside CSS selectors, OpenScrape records structural Element DNA fingerprints (tag hierarchy, semantic attributes, and text anchors) so scrapes keep working even when dynamic CSS class hashes change.'
      },
      {
        title: 'Embedded frames with ad filtering',
        meta: 'Scan embedded frame · Settings → General',
        body: 'When data lives inside a same-origin or granted iframe, the dashboard offers a one-click Scan embedded frame action. Ad, analytics, tracker, consent, and chat iframes (Google Ads, DoubleClick, Analytics, GTM) are automatically hidden by default.'
      },
      {
        title: 'Pre-extract actions',
        meta: 'Click triggers · Dismiss popups · Wait delays',
        body: 'Open Advanced options to run automated steps before each extraction: click buttons such as "Show more" or contact revealers, dismiss cookie banners or modals, or wait a set duration for late-loading widgets.'
      }
    ]
  },
  {
    id: 'pagination',
    label: 'Pagination & URL Queues',
    lead: 'Scale from a single page to multi-page crawls, infinite feeds, sitemaps, or imported URL lists with built-in pacing controls.',
    items: [
      {
        title: 'Next button & Load more pagination',
        meta: 'Visual picker · Auto-detect optional',
        body: 'Click Locate "Next" to pick a pagination link visually, or select Load more button to click a repeating loader until no new rows appear. Configure max pages, delay, random jitter, timeout, and retries in Advanced options.'
      },
      {
        title: 'Infinite scroll & virtualized lists',
        meta: 'MutationObserver · Recycled DOM capture',
        body: 'Scrolls pages automatically until results stop growing. For React Virtualized feeds or recycled-DOM tables that unmount off-screen rows, enable Virtualized list capture to harvest every row incrementally while scrolling.'
      },
      {
        title: 'URL ranges, Sitemaps & imported lists',
        meta: 'Templates · RSS / XML sitemaps · .txt / .csv',
        body: 'Choose URL range / queue mode to crawl numbered templates like https://example.com/page/{1..10}, auto-discover URLs from a site sitemap or RSS feed with optional keyword filtering, or paste and import .txt / .csv link lists.'
      },
      {
        title: 'Controlled concurrency & smart naming',
        meta: '1–5 parallel workers · Auto session names',
        body: 'Run up to 5 parallel workers for multi-URL queues and detail scrapes with configurable request pacing. Sessions receive descriptive auto-generated names that you can edit or regenerate in Advanced options.'
      }
    ]
  },
  {
    id: 'details',
    label: 'Two-Phase Details Mode',
    lead: 'Follow every link collected in your list table to enrich rows with fields from each linked detail page.',
    items: [
      {
        title: 'Automatic detail schema sampling',
        meta: 'Details mode · Sample 1–10 pages',
        body: 'Switch the dashboard toggle from List mode to Details mode, pick the column holding detail links, and click Generate detail columns. OpenScrape samples the first 1–10 linked pages and builds a ready-to-edit schema.'
      },
      {
        title: 'Multi-source structured extraction',
        meta: 'JSON-LD · Microdata · Readability · Label-value',
        body: 'Extracts fields from JSON-LD structured data, embedded app JSON, Microdata, OpenGraph/meta tags, label-value pairs, and Mozilla Readability article bodies—plus visual Pick field on page and per-column Re-pick.'
      },
      {
        title: 'Fast HTML fetch with SPA tab fallback',
        meta: 'Settings → Crawl & AI · Automatic fallback',
        body: 'When Fast HTML fetch is enabled, OpenScrape fetches and parses static detail pages directly without opening a browser tab. If a page requires client-side JavaScript rendering, it falls back seamlessly to a background tab.'
      },
      {
        title: 'Heavy asset blocking',
        meta: 'Images · Fonts · Media blocked during runs',
        body: 'Keep Block heavy assets enabled to skip images, fonts, and media on background crawl tabs—cutting bandwidth and speeding up large detail-page runs without altering DOM text or links.'
      }
    ]
  }
];

const AI_SETUP_STEPS: StepItem[] = [
  {
    num: '01',
    title: 'Use Chrome with Built-in AI',
    text: 'Run Chrome desktop with Prompt API support. If your version requires flags, enable chrome://flags/#prompt-api-for-gemini-nano and chrome://flags/#optimization-guide-on-device-model, then relaunch Chrome.'
  },
  {
    num: '02',
    title: 'Enable the fallback option',
    text: 'In the OpenScrape dashboard, open Settings → Crawl & AI (or Advanced options while in Details mode) and enable Chrome Built-in AI (Gemini Nano) detail fallback.'
  },
  {
    num: '03',
    title: 'Download Gemini Nano once',
    text: 'If Chrome reports that weights are downloadable, click Download Gemini Nano right here or in Settings. Chrome stores the on-device model locally and shows live 0–100% progress.'
  },
  {
    num: '04',
    title: 'Run Details mode normally',
    text: 'Deterministic extractors always run first. Local AI only fills detail columns that remain empty—reading cleaned Readability text with a strict JSON Schema so missing values stay blank instead of being guessed.'
  }
];

const TRANSFORM_SUMMARY: CapabilityItem[] = [
  {
    title: 'Numbers, currency & whitespace',
    meta: 'Trim · $1,299.00 → 1299 · €1.299,50 → 1299.5',
    body: 'Strip leading/trailing spaces and extract clean numeric values from international currencies and localized thousand/decimal separators with optional fixed decimal places.'
  },
  {
    title: 'Country-aware phone & email cleaning',
    meta: 'E.164 · International · National · Email regex',
    body: 'Extract email addresses or clean phone numbers using a country selector (or auto-detect) and format them consistently to E.164, International, or National standards.'
  },
  {
    title: 'Dates, URLs, regex & affixes',
    meta: 'ISO dates · Natural language · Regex · Resolve URL',
    body: 'Normalize standard and natural-language dates (such as "2 days ago") to ISO format, resolve relative links against the page URL, run regex extract/replace, pick split tokens, or add prefixes and suffixes.'
  },
  {
    title: 'Non-destructive split columns',
    meta: 'Split column tab · Custom delimiter · Hide original',
    body: 'Open the sliders menu on any column header and switch to Split column to break values like "Austin, TX" into multiple named columns with live previews and an optional Hide original toggle.'
  }
];

const WORKFLOW_ITEMS: CapabilityItem[] = [
  {
    title: 'Grid cleaning bar & export parity',
    meta: 'Quick search · Hide empty · Deduplicate · CSV / Excel / JSONL',
    body: 'Filter rows live with quick search, AG Grid column filters, Hide empty rows, and deduplication by any column or all visible columns. Every active transform and cleaning rule applies identically to CSV, Excel (.xlsx), JSONL, and clipboard exports.'
  },
  {
    title: 'Reusable site recipes',
    meta: 'Bookmark menu · Domain / path / URLPattern · JSON import/export',
    body: 'Save your working selectors, renamed columns, transforms, split columns, pagination, pre-actions, and detail schema as a Site Recipe. Revisiting a matching site surfaces the recipe in one click, and recipes import or export as validated JSON.'
  },
  {
    title: 'Saved datasets & crash recovery',
    meta: 'Datasets menu · Storage size · Open in grid · Pause / resume',
    body: 'Every scrape persists locally in IndexedDB and OPFS with per-dataset storage sizes. Click any saved dataset to reopen it in the table, download CSV, Excel, or JSONL straight from history, or resume paused and interrupted runs.'
  }
];

const SETTINGS_REFERENCE: CapabilityItem[] = [
  {
    title: 'General',
    meta: 'Language · Inspection · Ad iframe filter',
    body: 'Switch between English and Bengali (বাংলা), configure auto-inspect and page highlights, adjust preview row limits (25–250), toggle automatic Next-button detection, and skip ad/analytics embedded frame prompts.'
  },
  {
    title: 'Crawl & AI',
    meta: 'Pacing · Fast fetch · Incognito · Gemini Nano',
    body: 'Set default delay, jitter, timeout, retries, and worker concurrency; toggle Fast HTML fetch, heavy asset blocking, Stop on CAPTCHA / HTTP 403 / 429 / login walls, Incognito sandbox mode, and Chrome Built-in AI fallback.'
  },
  {
    title: 'Export',
    meta: 'CSV delimiter · UTF-8 BOM · Source URLs',
    body: 'Choose comma, semicolon, or tab CSV delimiters, include a UTF-8 BOM for Excel compatibility, customize empty-cell placeholders, and optionally append each row’s _sourceUrl.'
  },
  {
    title: 'Data & Access',
    meta: 'Local storage · JSON logs · Site permissions',
    body: 'Inspect stored session and row counts, enable and download detailed JSON diagnostic logs, clear local history, and review or revoke optional host permissions granted to specific origins at any time.'
  }
];

function getSystemTheme(): Theme {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function describeAiStatus(
  status: BuiltInAiAvailability | 'checking',
  isDownloading: boolean,
  progress: number | null
): { heading: string; detail: string } {
  if (isDownloading) {
    const pct = progress ?? 0;
    return {
      heading: `Downloading Gemini Nano (${pct}%)`,
      detail: 'Chrome is fetching the on-device weights into local browser storage. Keep this tab open until completion.'
    };
  }
  switch (status) {
    case 'checking':
      return {
        heading: 'Checking browser support…',
        detail: 'Detecting whether Chrome’s on-device LanguageModel API is exposed in this browser.'
      };
    case 'available':
      return {
        heading: 'Ready on this browser',
        detail: 'Chrome Built-in AI (Gemini Nano) is installed locally. Turn it on in Settings → Crawl & AI to use it in Details mode.'
      };
    case 'downloadable':
      return {
        heading: 'Supported — model download needed',
        detail: 'This browser supports Gemini Nano, and weights can be downloaded once directly from Chrome with zero API keys.'
      };
    case 'downloading':
      return {
        heading: 'Download already in progress',
        detail: 'Chrome is currently downloading Gemini Nano in the background. Re-check availability in a moment.'
      };
    case 'unavailable':
      return {
        heading: 'Not available in this browser',
        detail: 'Requires Chrome desktop with the Prompt API enabled. On Firefox and other browsers, OpenScrape uses deterministic extractors automatically.'
      };
  }
}

export const Landing: React.FC = () => {
  const [theme, setTheme] = useState<Theme>(getSystemTheme);
  const [activeScrapingTab, setActiveScrapingTab] = useState<ScrapingTabId>('detection');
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

  const currentScrapingTab =
    SCRAPING_TABS.find((tab) => tab.id === activeScrapingTab) ?? SCRAPING_TABS[0];
  const aiSummary = describeAiStatus(aiStatus, isAiDownloading, aiProgress);

  const handleScrapingTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const nextTab = SCRAPING_TABS[(index + delta + SCRAPING_TABS.length) % SCRAPING_TABS.length];
    setActiveScrapingTab(nextTab.id);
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

        <nav className="topnav" aria-label="Guide sections">
          <a href="#quick-start" className="topnav-link">Quick Start</a>
          <a href="#scraping" className="topnav-link">Scraping</a>
          <a href="#local-ai" className="topnav-link">Local AI</a>
          <a href="#cleaning" className="topnav-link">Cleaning</a>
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
            <p className="hero-meta">
              <span>Local-first browser extension</span>
              <span aria-hidden="true">·</span>
              <span>Chrome &amp; Firefox</span>
              <span aria-hidden="true">·</span>
              <span>Optional on-device AI</span>
            </p>
            <h1 id="hero-title">Turn web pages into clean tables.</h1>
            <p className="lede">
              Extract tables, repeating lists, and linked detail pages directly in your browser. Clean columns inline, reuse site recipes, and optionally fill missing detail fields with on-device Chrome Gemini Nano—without sending data to external servers.
            </p>
            <div className="actions">
              <button type="button" className="btn-primary" onClick={handleOpenDashboard}>
                Open dashboard
              </button>
              <a href="#local-ai" className="btn-link">
                Set up Local AI
              </a>
            </div>
          </div>

          <figure className="toolbar-diagram" aria-label="Pin OpenScrape from the browser extensions toolbar menu">
            <svg viewBox="0 0 320 148" fill="none" role="img" aria-hidden="true">
              {/* Browser top bar */}
              <rect x="0.75" y="0.75" width="318.5" height="44.5" rx="9.25" className="svg-surface" strokeWidth="1.5" />
              {/* Address bar */}
              <rect x="14" y="12" width="194" height="22" rx="6" className="svg-subtle" />
              <line x1="26" y1="23" x2="112" y2="23" className="svg-muted-stroke" strokeWidth="2" strokeLinecap="round" />

              {/* Pinned OpenScrape icon highlight */}
              <rect x="220" y="10" width="26" height="26" rx="6" className="svg-accent-soft" />
              <image href="/icon/32.png" x="225" y="15" width="16" height="16" />

              {/* Extensions puzzle icon */}
              <rect x="254" y="10" width="26" height="26" rx="6" className="svg-subtle" />
              <path
                d="M265 17.5a1.5 1.5 0 1 1 3 0v1h2a1 1 0 0 1 1 1v2h1a1.5 1.5 0 1 1 0 3h-1v2a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-2h1a1.5 1.5 0 1 0 0-3h-1v-2a1 1 0 0 1 1-1h2v-1Z"
                className="svg-muted-stroke"
                strokeWidth="1.35"
                strokeLinejoin="round"
              />

              {/* Overflow dots */}
              <circle cx="295" cy="18" r="1.25" className="svg-muted-fill" />
              <circle cx="295" cy="23" r="1.25" className="svg-muted-fill" />
              <circle cx="295" cy="28" r="1.25" className="svg-muted-fill" />

              {/* Connector */}
              <path d="M267 46v10" className="svg-line-stroke" strokeWidth="1.25" strokeDasharray="2.5 2.5" />

              {/* Extensions dropdown preview */}
              <rect x="116" y="56" width="188" height="84" rx="9" className="svg-surface" strokeWidth="1.5" />
              <text x="132" y="77" className="svg-label">Extensions</text>
              <line x1="117" y1="88" x2="303" y2="88" className="svg-line-stroke" strokeWidth="1" />

              {/* OpenScrape row in menu */}
              <rect x="125" y="96" width="170" height="34" rx="6" className="svg-accent-soft" />
              <image href="/icon/32.png" x="133" y="105" width="16" height="16" />
              <text x="157" y="117" className="svg-ink-text">OpenScrape</text>

              {/* Pin icon */}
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

        {/* 01. Quick Start */}
        <section id="quick-start" className="doc-section" aria-labelledby="quick-start-heading">
          <div className="section-head">
            <span className="section-num">01</span>
            <div>
              <h2 id="quick-start-heading" className="section-title">Quick Start</h2>
              <p className="section-lede">Go from any open webpage tab to a structured dataset in three steps.</p>
            </div>
          </div>

          <ol className="steps">
            {QUICK_START_STEPS.map((step) => (
              <li key={step.num} className="step">
                <span className="step-num">{step.num}</span>
                <h3 className="step-title">{step.title}</h3>
                <p className="step-text">{step.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <hr className="divider" />

        {/* 02. Extraction & Crawl Modes */}
        <section id="scraping" className="doc-section" aria-labelledby="scraping-heading">
          <div className="section-head section-head-split">
            <div className="section-head-main">
              <span className="section-num">02</span>
              <div>
                <h2 id="scraping-heading" className="section-title">Extraction &amp; Crawl Modes</h2>
                <p className="section-lede">
                  Handle simple HTML tables, infinite virtualized feeds, multi-page queues, and two-phase list-to-detail crawls from one workspace.
                </p>
              </div>
            </div>

            <div className="segmented-tabs" role="tablist" aria-label="Extraction capabilities">
              {SCRAPING_TABS.map((tab, index) => {
                const selected = tab.id === activeScrapingTab;
                return (
                  <button
                    key={tab.id}
                    id={`scraping-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`scraping-panel-${tab.id}`}
                    tabIndex={selected ? 0 : -1}
                    className={`segmented-tab${selected ? ' is-active' : ''}`}
                    onClick={() => setActiveScrapingTab(tab.id)}
                    onKeyDown={(e) => handleScrapingTabKeyDown(e, index)}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            id={`scraping-panel-${currentScrapingTab.id}`}
            role="tabpanel"
            aria-labelledby={`scraping-tab-${currentScrapingTab.id}`}
            className="tabpanel"
          >
            <p className="tabpanel-lead">{currentScrapingTab.lead}</p>
            <div className="feature-grid">
              {currentScrapingTab.items.map((item) => (
                <article key={item.title} className="feature-card">
                  <p className="card-meta">{item.meta}</p>
                  <h3 className="card-title">{item.title}</h3>
                  <p className="card-body">{item.body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <hr className="divider" />

        {/* 03. On-Device AI (Chrome Built-in Gemini Nano) */}
        <section id="local-ai" className="doc-section" aria-labelledby="local-ai-heading">
          <div className="section-head">
            <span className="section-num">03</span>
            <div>
              <h2 id="local-ai-heading" className="section-title">Local Built-in AI (Chrome Gemini Nano)</h2>
              <p className="section-lede">
                Optional on-device extraction for messy detail pages—powered by Chrome’s built-in Prompt API with zero cloud requests or API keys.
              </p>
            </div>
          </div>

          <div className="ai-layout">
            <div className="ai-panel">
              <div className="ai-panel-header">
                <div>
                  <p className="card-meta">This browser · Prompt API (LanguageModel)</p>
                  <h3 className="ai-status-heading">{aiSummary.heading}</h3>
                </div>
                <div className="ai-panel-actions">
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
                    Check again
                  </button>
                </div>
              </div>

              <p className="card-body">{aiSummary.detail}</p>

              {isAiDownloading && (
                <progress
                  className="progress-bar"
                  value={aiProgress ?? 0}
                  max={100}
                  aria-label="Gemini Nano download progress"
                />
              )}

              <dl className="ai-facts">
                <div className="ai-fact">
                  <dt>When it runs</dt>
                  <dd>Opt-in only during Details mode, and only for detail columns left empty by structured parsers and CSS selectors.</dd>
                </div>
                <div className="ai-fact">
                  <dt>How accuracy is enforced</dt>
                  <dd>Reads cleaned Mozilla Readability page text with a strict JSON Schema response constraint. Returns empty text when a field is absent—never fabricates values.</dd>
                </div>
                <div className="ai-fact">
                  <dt>Privacy &amp; cross-browser behavior</dt>
                  <dd>Runs 100% locally inside Chrome. On Firefox or unsupported browsers, it is skipped silently while every deterministic extractor continues working.</dd>
                </div>
              </dl>
            </div>

            <ol className="ai-steps">
              {AI_SETUP_STEPS.map((step) => (
                <li key={step.num} className="ai-step">
                  <span className="step-num">{step.num}</span>
                  <div>
                    <h3 className="step-title">{step.title}</h3>
                    <p className="step-text">{step.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <hr className="divider" />

        {/* 04. Data Cleaning, Site Recipes & Saved Datasets */}
        <section id="cleaning" className="doc-section" aria-labelledby="cleaning-heading">
          <div className="section-head">
            <span className="section-num">04</span>
            <div>
              <h2 id="cleaning-heading" className="section-title">Cleaning, Recipes &amp; Saved Datasets</h2>
              <p className="section-lede">
                Transform values before export, save repeatable site setups, and return to any historical dataset stored on your device.
              </p>
            </div>
          </div>

          <div className="subsection-block">
            <h3 className="subsection-heading">Per-column transforms &amp; split columns</h3>
            <p className="subsection-note">
              Click the sliders icon in any table column header to chain live-previewed cleaning rules or split one column into several.
            </p>
            <div className="feature-grid">
              {TRANSFORM_SUMMARY.map((item) => (
                <article key={item.title} className="feature-card">
                  <p className="card-meta">{item.meta}</p>
                  <h4 className="card-title">{item.title}</h4>
                  <p className="card-body">{item.body}</p>
                </article>
              ))}
            </div>
          </div>

          <div className="workflow-grid">
            {WORKFLOW_ITEMS.map((item, idx) => (
              <article
                key={item.title}
                className={`feature-card${idx === 0 ? ' feature-card-wide' : ''}`}
              >
                <p className="card-meta">{item.meta}</p>
                <h3 className="card-title">{item.title}</h3>
                <p className="card-body">{item.body}</p>
              </article>
            ))}
          </div>
        </section>

        <hr className="divider" />

        {/* 05. Privacy, Permissions & Settings */}
        <section id="privacy" className="doc-section" aria-labelledby="privacy-heading">
          <div className="section-head">
            <span className="section-num">05</span>
            <div>
              <h2 id="privacy-heading" className="section-title">Privacy, Permissions &amp; Settings</h2>
              <p className="section-lede">
                Zero analytics, zero remote accounts, and least-privilege host permissions—organized across four tabs in the Settings drawer.
              </p>
            </div>
          </div>

          <div className="feature-grid">
            {SETTINGS_REFERENCE.map((item) => (
              <article key={item.title} className="feature-card">
                <p className="card-meta">{item.meta}</p>
                <h3 className="card-title">{item.title}</h3>
                <p className="card-body">{item.body}</p>
              </article>
            ))}
          </div>

          <div className="privacy-note-bar">
            <p className="privacy-note-text">
              <strong>Incognito sandbox tip:</strong> To scrape pages without your signed-in cookies, enable <em>Allow in Incognito</em> on the browser’s extension details page, then turn on <strong>Incognito sandbox mode</strong> under <strong>Settings → Crawl &amp; AI</strong>.
            </p>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="footer-left">
          <span className="brand-name">OpenScrape</span>
          <span className="footer-sep" aria-hidden="true">·</span>
          <span className="footer-note">Local-first browser scraper. All datasets and recipes remain on your device.</span>
        </div>
        <button type="button" className="btn-primary btn-sm" onClick={handleOpenDashboard}>
          Open dashboard
        </button>
      </footer>
    </div>
  );
};
