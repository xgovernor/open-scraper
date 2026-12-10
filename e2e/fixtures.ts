import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test as base, chromium, type BrowserContext, type Page } from '@playwright/test';
import { startFixtureServer, type FixtureServer } from './fixture-server';

const EXTENSION_PATH = resolve(process.cwd(), '.output', 'chrome-mv3');

export interface ManagedExtensionContext {
  context: BrowserContext;
  extensionId: string;
  openDashboard: () => Promise<Page>;
  close: () => Promise<void>;
}

async function launchExtensionContext(grantedOrigins: string[] = []): Promise<ManagedExtensionContext> {
  if (!existsSync(join(EXTENSION_PATH, 'manifest.json'))) {
    throw new Error(
      `Built Chrome MV3 extension not found at ${EXTENSION_PATH}. Run "npm run build:chrome" first.`
    );
  }

  const userDataDir = mkdtempSync(join(tmpdir(), 'openscrape-e2e-'));
  const launch = () =>
    chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: process.env.HEADED !== '1',
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        '--no-sandbox'
      ]
    });

  let context = await launch();
  let [sw] = context.serviceWorkers();
  if (!sw) {
    sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const extensionId = sw.url().split('/')[2];
  if (!extensionId) {
    await context.close();
    rmSync(userDataDir, { recursive: true, force: true });
    throw new Error(`Could not parse extensionId from service worker URL: ${sw.url()}`);
  }

  // Simulate user-approved optional_host_permissions for local fixture origins in headless Chromium
  if (grantedOrigins.length > 0) {
    await context.close();
    const prefPath = join(userDataDir, 'Default', 'Preferences');
    const prefs = JSON.parse(readFileSync(prefPath, 'utf8'));
    const extEntry = prefs?.extensions?.settings?.[extensionId];
    if (!extEntry) {
      rmSync(userDataDir, { recursive: true, force: true });
      throw new Error(`Extension settings entry not found for ${extensionId} in Chrome Preferences`);
    }
    extEntry.active_permissions = extEntry.active_permissions || {};
    extEntry.granted_permissions = extEntry.granted_permissions || {};
    extEntry.active_permissions.explicit_host = [...grantedOrigins];
    extEntry.granted_permissions.explicit_host = [...grantedOrigins];
    writeFileSync(prefPath, JSON.stringify(prefs), 'utf8');

    context = await launch();
    let [sw2] = context.serviceWorkers();
    if (!sw2) {
      sw2 = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    }
  }

  const openDashboard = async (): Promise<Page> => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html`, { waitUntil: 'domcontentloaded' });
    return page;
  };

  return {
    context,
    extensionId,
    openDashboard,
    close: async () => {
      await context.close().catch(() => {});
      rmSync(userDataDir, { recursive: true, force: true });
    }
  };
}

export interface ExtensionFixtures {
  fixtureServer: FixtureServer;
  launchExtension: (grantedOrigins?: string[]) => Promise<ManagedExtensionContext>;
}

export const test = base.extend<ExtensionFixtures>({
  fixtureServer: async ({}, use) => {
    const server = await startFixtureServer();
    await use(server);
    await server.close();
  },

  launchExtension: async ({}, use) => {
    const active: ManagedExtensionContext[] = [];
    await use(async (grantedOrigins = ['http://127.0.0.1/*']) => {
      const managed = await launchExtensionContext(grantedOrigins);
      active.push(managed);
      return managed;
    });
    for (const managed of active) {
      await managed.close();
    }
  }
});

export { expect } from '@playwright/test';
