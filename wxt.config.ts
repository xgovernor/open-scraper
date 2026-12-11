import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

const EXTENSION_ICONS = {
  16: 'icon/16.png',
  32: 'icon/32.png',
  48: 'icon/48.png',
  96: 'icon/96.png',
  128: 'icon/128.png'
};

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifestVersion: 3,
  manifest: ({ browser }) => ({
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    incognito: 'spanning',
    icons: EXTENSION_ICONS,
    permissions: ['activeTab', 'storage', 'tabs', 'scripting', 'declarativeNetRequest', 'webNavigation'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    action: {
      default_title: '__MSG_actionTitle__',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png'
      }
    },
    ...(browser === 'chrome'
      ? {
          minimum_chrome_version: '114'
        }
      : {}),
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'openscrape@openscrape.dev',
              strict_min_version: '128.0',
              data_collection_permissions: {
                required: ['none']
              }
            }
          }
        }
      : {})
  }),
  vite: ({ mode }) => ({
    plugins: [tailwindcss()],
    build: {
      sourcemap: mode === 'development' ? 'inline' : false,
      target: 'es2022',
      minify: 'esbuild',
      chunkSizeWarningLimit: 1800
    },
    esbuild: mode === 'production' ? { drop: ['debugger'] } : undefined
  }),
  zip: {
    name: 'openscrape',
    artifactTemplate: '{{name}}-{{packageVersion}}-{{browser}}.zip',
    sourcesTemplate: '{{name}}-{{packageVersion}}-sources.zip',
    excludeSources: [
      '.aistudio/**',
      '.scratch/**',
      '.agents/**',
      '.github/**',
      'docs/**',
      'e2e/**',
      'playwright.config.ts',
      'playwright-report/**',
      'test-results/**',
      '*.zip',
      '*.log'
    ]
  }
});

