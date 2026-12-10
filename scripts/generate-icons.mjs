import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const sourceLogo = resolve(rootDir, 'assets/logo.webp');
const outDir = resolve(rootDir, 'public/icon');
const SIZES = [16, 32, 48, 96, 128];

if (!existsSync(sourceLogo)) {
  console.error(`Source logo not found at ${sourceLogo}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });

// Identify dimensions so the circular alpha mask adapts cleanly to any square source logo.
const dimsRaw = execFileSync('identify', ['-format', '%w %h', sourceLogo], {
  encoding: 'utf8'
}).trim();
const [width, height] = dimsRaw.split(/\s+/).map(Number);

if (!width || !height) {
  console.error(`Could not read dimensions of ${sourceLogo}: "${dimsRaw}"`);
  process.exit(1);
}

const cx = (width - 1) / 2;
const cy = (height - 1) / 2;
// Slightly inset radius (1.5px) removes any baked anti-aliased fringe against non-transparent corners.
const radius = Math.min(width, height) / 2 - 1.5;

for (const size of SIZES) {
  const outPath = resolve(outDir, `${size}.png`);
  // Apply an anti-aliased circular alpha mask at full resolution, then downsample with Lanczos.
  execFileSync('convert', [
    sourceLogo,
    '-alpha',
    'set',
    '(',
    '+clone',
    '-alpha',
    'extract',
    '-fill',
    'black',
    '-colorize',
    '100',
    '-fill',
    'white',
    '-draw',
    `circle ${cx},${cy} ${cx},${cy - radius}`,
    ')',
    '-alpha',
    'off',
    '-compose',
    'CopyOpacity',
    '-composite',
    '-filter',
    'Lanczos',
    '-resize',
    `${size}x${size}`,
    '-strip',
    `PNG32:${outPath}`
  ]);
}

console.log(`Generated ${SIZES.length} transparent PNG icons in public/icon/ from assets/logo.webp.`);
