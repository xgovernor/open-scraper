import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const outputDir = resolve(rootDir, '.output');
const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));
const version = pkg.version;

const targets = [
  { browser: 'chrome', dir: 'chrome-mv3', zip: `openscrape-${version}-chrome.zip` },
  { browser: 'firefox', dir: 'firefox-mv3', zip: `openscrape-${version}-firefox.zip` }
];

const expectedArtifacts = [
  ...targets.map((t) => t.zip),
  `openscrape-${version}-sources.zip`
];

const errors = [];

function parseMajorVersion(ver) {
  const match = String(ver ?? '').match(/^(\d+)/);
  return match ? Number(match[1]) : 0;
}

for (const { browser, dir, zip } of targets) {
  const buildDir = resolve(outputDir, dir);
  const manifestPath = resolve(buildDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    errors.push(`Missing manifest.json for ${browser} at ${manifestPath}`);
    continue;
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.manifest_version !== 3) {
    errors.push(`${browser} manifest_version is ${manifest.manifest_version}, expected 3`);
  }
  if (manifest.version !== version) {
    errors.push(`${browser} manifest version (${manifest.version}) does not match package.json (${version})`);
  }

  // Least-privilege permission invariants
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  if (!perms.includes('activeTab')) {
    errors.push(`${browser} manifest is missing required "activeTab" permission`);
  }
  if (Array.isArray(manifest.host_permissions) && manifest.host_permissions.length > 0) {
    errors.push(`${browser} manifest must not declare static host_permissions (found: ${manifest.host_permissions.join(', ')})`);
  }
  const optHosts = Array.isArray(manifest.optional_host_permissions) ? manifest.optional_host_permissions : [];
  if (!optHosts.includes('http://*/*') || !optHosts.includes('https://*/*')) {
    errors.push(`${browser} manifest must declare optional_host_permissions for http://*/* and https://*/*`);
  }
  if (Array.isArray(manifest.content_scripts) && manifest.content_scripts.length > 0) {
    errors.push(`${browser} manifest must not declare static content_scripts (content script must be injected at runtime)`);
  }

  // Runtime-injectable content script must be present in bundle
  const runtimeContentScript = resolve(buildDir, 'content-scripts', 'content.js');
  if (!existsSync(runtimeContentScript)) {
    errors.push(`${browser} build is missing runtime content script at content-scripts/content.js`);
  }

  // Icon integrity
  const iconPaths = new Set([
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {})
  ]);
  if (iconPaths.size === 0) {
    errors.push(`${browser} manifest is missing icons`);
  }
  for (const relPath of iconPaths) {
    const absIcon = resolve(buildDir, relPath);
    if (!existsSync(absIcon)) {
      errors.push(`${browser} manifest references missing icon file: ${relPath}`);
    }
  }

  // Firefox AMO invariants
  if (browser === 'firefox') {
    const gecko = manifest.browser_specific_settings?.gecko;
    if (!gecko?.id) {
      errors.push('Firefox manifest is missing browser_specific_settings.gecko.id');
    }
    if (parseMajorVersion(gecko?.strict_min_version) < 128) {
      errors.push(
        `Firefox strict_min_version must be >= 128.0 for MV3 optional_host_permissions (found: ${gecko?.strict_min_version ?? 'unset'})`
      );
    }
    const dcp = gecko?.data_collection_permissions?.required;
    if (!Array.isArray(dcp) || !dcp.includes('none')) {
      errors.push('Firefox manifest is missing browser_specific_settings.gecko.data_collection_permissions.required: ["none"]');
    }
  }

  const zipPath = resolve(outputDir, zip);
  if (!existsSync(zipPath)) {
    errors.push(`Missing release zip for ${browser}: ${zipPath}`);
  }
}

// Run Mozilla addons-linter against the Firefox MV3 package
const firefoxZipPath = resolve(outputDir, `openscrape-${version}-firefox.zip`);
const addonsLinterBin = resolve(
  rootDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'addons-linter.cmd' : 'addons-linter'
);

if (existsSync(firefoxZipPath)) {
  if (!existsSync(addonsLinterBin)) {
    errors.push('addons-linter binary not found in node_modules/.bin (run npm install)');
  } else {
    let rawJson = '';
    try {
      rawJson = execFileSync(addonsLinterBin, ['--output=json', firefoxZipPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      rawJson = String(err?.stdout ?? '');
      if (!rawJson.trim()) {
        errors.push(`addons-linter execution failed: ${err?.stderr || err?.message || String(err)}`);
      }
    }

    if (rawJson.trim()) {
      try {
        const report = JSON.parse(rawJson);
        const errCount = report?.summary?.errors ?? 0;
        const warnCount = report?.summary?.warnings ?? 0;
        const noticeCount = report?.summary?.notices ?? 0;
        if (errCount > 0) {
          for (const item of report.errors ?? []) {
            errors.push(`addons-linter error [${item.code}]: ${item.message} (${item.file || 'manifest'})`);
          }
        } else {
          console.log(
            `✓ addons-linter passed (0 errors, ${warnCount} warnings, ${noticeCount} notices)`
          );
        }
      } catch (parseErr) {
        errors.push(`Could not parse addons-linter JSON output: ${parseErr.message}`);
      }
    }
  }
}

const checksumLines = [];
for (const filename of expectedArtifacts) {
  const filePath = resolve(outputDir, filename);
  if (!existsSync(filePath)) {
    errors.push(`Missing release artifact: ${filePath}`);
    continue;
  }
  const buf = readFileSync(filePath);
  const hash = createHash('sha256').update(buf).digest('hex');
  const kb = (statSync(filePath).size / 1024).toFixed(1);
  checksumLines.push(`${hash}  ${filename}`);
  console.log(`✓ ${filename} (${kb} KB)  sha256:${hash.slice(0, 12)}…`);
}

if (errors.length > 0) {
  console.error('\nProduction package verification failed:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

const checksumFile = resolve(outputDir, `openscrape-${version}-SHA256SUMS.txt`);
writeFileSync(checksumFile, `${checksumLines.join('\n')}\n`, 'utf8');
console.log(`✓ Checksums written to .output/openscrape-${version}-SHA256SUMS.txt`);
