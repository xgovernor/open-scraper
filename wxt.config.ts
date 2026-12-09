import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: {
    name: 'OpenScrape',
    description: 'Local-first, resumable web scraper for tables and lists',
    permissions: ['storage', 'tabs'],
    action: {
      default_title: 'Open OpenScrape Dashboard'
    }
  }
});
