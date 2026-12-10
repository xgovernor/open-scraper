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

  if (browser === 'firefox' && !manifest.browser_specific_settings?.gecko?.id) {
    errors.push('Firefox manifest is missing browser_specific_settings.gecko.id');
  }

  const zipPath = resolve(outputDir, zip);
  if (!existsSync(zipPath)) {
    errors.push(`Missing release zip for ${browser}: ${zipPath}`);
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
