import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'OpenScrape',
    description: 'Local-first, resumable web scraper for tables and lists',
    incognito: 'spanning',
    permissions: ['storage', 'tabs', 'scripting'],
    host_permissions: ['http://*/*', 'https://*/*'],
    action: {
      default_title: 'Open OpenScrape'
    }
  }
});
