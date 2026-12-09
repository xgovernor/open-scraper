import React from 'react';

const points = [
  {
    title: 'Detect tables and lists',
    text: 'Open a page and click the OpenScrape icon. It finds repeating rows automatically.'
  },
  {
    title: 'Scrape across pages',
    text: 'Run a single page, URL range, next-button flow, or infinite scroll.'
  },
  {
    title: 'Export locally',
    text: 'Save results to CSV, Excel, or JSONL. Your data stays in your browser.'
  }
];

export const Landing: React.FC = () => {
  return (
    <main className="page">
      <div className="card">
        <p className="eyebrow">OpenScrape</p>
        <h1>Scrape web tables and lists.</h1>
        <p className="lede">
          A local-first browser extension for collecting structured data from the current page.
        </p>

        <div className="points">
          {points.map((point) => (
            <div key={point.title} className="point">
              <h2>{point.title}</h2>
              <p>{point.text}</p>
            </div>
          ))}
        </div>

        <p className="hint">
          To start, open a page with data and click the <strong>OpenScrape</strong> extension icon.
        </p>
      </div>
    </main>
  );
};
