import React, { useEffect, useRef, useState } from 'react';
import type { DashboardGetSettingsResponse } from '../../shared/protocol';
import type { ExtensionSettings } from '../../shared/types';

type Theme = 'light' | 'dark';

interface Step {
  num: string;
  title: string;
  text: string;
}

const STEPS: Step[] = [
  {
    num: '01',
    title: 'Pin to toolbar',
    text: 'Open the extensions menu in your browser toolbar and pin OpenScrape for one-click access.'
  },
  {
    num: '02',
    title: 'Click on any page',
    text: 'Visit a page with a list or table, then click the icon to auto-detect rows or pick fields.'
  },
  {
    num: '03',
    title: 'Scrape and export',
    text: 'Collect across pages or detail links and save directly to CSV, Excel, or JSONL.'
  }
];

function getSystemTheme(): Theme {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export const Landing: React.FC = () => {
  const [theme, setTheme] = useState<Theme>(getSystemTheme);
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
        <div className="brand">
          <svg
            className="brand-mark"
            width="18"
            height="18"
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
          >
            <rect x="2" y="2" width="16" height="16" rx="3.5" stroke="currentColor" strokeWidth="1.75" />
            <line x1="2.75" y1="7.5" x2="17.25" y2="7.5" stroke="currentColor" strokeWidth="1.5" />
            <line x1="8" y1="7.5" x2="8" y2="17.25" stroke="currentColor" strokeWidth="1.5" />
          </svg>
          <span className="brand-name">OpenScrape</span>
        </div>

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

      <main className="main">
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <h1 id="hero-title">Turn web pages into clean tables.</h1>
            <p className="lede">
              Local-first scraper for tables, lists, and detail pages. Nothing leaves your browser.
            </p>
            <div className="actions">
              <button type="button" className="btn-primary" onClick={handleOpenDashboard}>
                Open dashboard
              </button>
              <span className="action-note">Works on any webpage tab</span>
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
              <rect x="226" y="16" width="14" height="14" rx="2.5" className="svg-accent-stroke" strokeWidth="1.6" />
              <line x1="226.5" y1="20.8" x2="239.5" y2="20.8" className="svg-accent-stroke" strokeWidth="1.4" />
              <line x1="231.5" y1="20.8" x2="231.5" y2="29.5" className="svg-accent-stroke" strokeWidth="1.4" />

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
              <rect x="134" y="106" width="14" height="14" rx="2.5" className="svg-accent-stroke" strokeWidth="1.5" />
              <line x1="134.5" y1="110.8" x2="147.5" y2="110.8" className="svg-accent-stroke" strokeWidth="1.3" />
              <line x1="139.5" y1="110.8" x2="139.5" y2="119.5" className="svg-accent-stroke" strokeWidth="1.3" />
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

        <section aria-label="Quick start steps">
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
      </main>
    </div>
  );
};
