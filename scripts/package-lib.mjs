import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = join(__dirname, '..');

export const CHROME_TARGET = 'chrome';
export const EDGE_TARGET = 'edge';
export const FIREFOX_TARGET = 'firefox';
export const TARGETS = [CHROME_TARGET, EDGE_TARGET, FIREFOX_TARGET];

export const MAX_NAME_LEN = 45;
export const MAX_DESC_LEN = 132;
export const MAX_ZIP_BYTES = 10 * 1024 * 1024; // 10 MB

export const RUNTIME_ENTRIES = [
  'manifest.json',
  '_locales',
  'icons',
  'patterns',
  'src',
  'LICENSE',
  'PRIVACY.md',
];

const EXCLUDE_GLOBS = ['*.svg', '*.map', '**/.DS_Store'];
const FIREFOX_MIN_DATA_CONSENT_VERSION = 140;
const FIREFOX_DATA_COLLECTION_REQUIRED = [
  'authenticationInfo',
  'websiteActivity',
  'websiteContent',
];

/**
 * Parses top-level `importScripts(...)` entries from `src/background/service-worker.js`
 * and resolves them to extension-root-relative paths (`src/...`) in load order.
 */
export function extractServiceWorkerDeps(rootDir = DEFAULT_ROOT) {
  const swRel = 'src/background/service-worker.js';
  const swPath = join(rootDir, swRel);
  if (!existsSync(swPath)) {
    throw new Error(`Missing ${swRel}`);
  }
  const source = readFileSync(swPath, 'utf8');
  const match = source.match(/importScripts\s*\(([\s\S]*?)\)/);
  if (!match) {
    return [];
  }
  const deps = [];
  const strRe = /['"]([^'"]+)['"]/g;
  let m;
  while ((m = strRe.exec(match[1])) !== null) {
    const resolved = normalize(join('src/background', m[1])).replace(/\\/g, '/');
    deps.push(resolved);
  }
  return deps;
}

function parseMajorVersion(versionStr) {
  const m = String(versionStr || '').match(/^(\d+)/);
  return m ? Number(m[1]) : 0;
}

/**
 * Produces the store-specific manifest object from the canonical MV3 manifest.json.
 */
export function transformManifestForTarget(baseManifest, target, { rootDir = DEFAULT_ROOT } = {}) {
  const manifest = structuredClone(baseManifest);

  if (target === CHROME_TARGET) {
    return manifest;
  }

  if (target === EDGE_TARGET) {
    // Edge Add-ons is Chromium MV3 and does not use Mozilla's gecko metadata.
    delete manifest.browser_specific_settings;
    return manifest;
  }

  if (target === FIREFOX_TARGET) {
    const deps = extractServiceWorkerDeps(rootDir);
    const swEntry = manifest.background?.service_worker || 'src/background/service-worker.js';
    manifest.background = {
      scripts: [...deps, swEntry],
    };

    const existingGecko = manifest.browser_specific_settings?.gecko || {};
    const existingMin = parseMajorVersion(existingGecko.strict_min_version);
    manifest.browser_specific_settings = {
      ...manifest.browser_specific_settings,
      gecko: {
        ...existingGecko,
        id: existingGecko.id || 'bgm-toolbox@boardgamematcher.com',
        strict_min_version:
          existingMin >= FIREFOX_MIN_DATA_CONSENT_VERSION
            ? existingGecko.strict_min_version
            : `${FIREFOX_MIN_DATA_CONSENT_VERSION}.0`,
        data_collection_permissions: {
          required: [...FIREFOX_DATA_COLLECTION_REQUIRED],
        },
      },
    };
    return manifest;
  }

  throw new Error(`Unsupported packaging target: ${target}`);
}

export function validateTarget(target, { rootDir = DEFAULT_ROOT } = {}) {
  if (!TARGETS.includes(target)) {
    return { manifest: null, errors: [`Unsupported target: ${target}`] };
  }

  const errors = [];
  const baseManifest = JSON.parse(readFileSync(join(rootDir, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const manifest = transformManifestForTarget(baseManifest, target, { rootDir });

  if (manifest.manifest_version !== 3) {
    errors.push(`manifest_version must be 3 (got ${manifest.manifest_version})`);
  }

  if (manifest.version !== pkg.version) {
    errors.push(
      `Version mismatch: manifest.json (${manifest.version}) !== package.json (${pkg.version})`
    );
  }

  const lockPath = join(rootDir, 'package-lock.json');
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    if (lock.version !== manifest.version || lock.packages?.['']?.version !== manifest.version) {
      errors.push(
        `Version mismatch: package-lock.json (${lock.version} / ${lock.packages?.['']?.version}) !== manifest.json (${manifest.version})`
      );
    }
  }

  const popupHtmlPath = join(rootDir, 'src/popup/popup.html');
  if (existsSync(popupHtmlPath)) {
    const popupHtml = readFileSync(popupHtmlPath, 'utf8');
    const verMatch = popupHtml.match(/id="settings-version"[^>]*>\s*v(\d+\.\d+\.\d+)\s*</);
    if (verMatch && verMatch[1] !== manifest.version) {
      errors.push(
        `Version mismatch: src/popup/popup.html (#settings-version v${verMatch[1]}) !== manifest.json (v${manifest.version})`
      );
    }
  }

  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    errors.push(`manifest.json version "${manifest.version}" is not valid semver (X.Y.Z)`);
  }

  for (const cs of manifest.content_scripts ?? []) {
    if (cs.matches?.includes('<all_urls>')) {
      errors.push(
        `content_scripts entry (${(cs.js ?? []).join(', ')}) uses <all_urls>; scope to explicit domains`
      );
    }
  }

  const localesDir = join(rootDir, '_locales');
  const locales = readdirSync(localesDir).filter((d) =>
    statSync(join(localesDir, d)).isDirectory()
  );
  const enMessages = JSON.parse(readFileSync(join(localesDir, 'en', 'messages.json'), 'utf8'));
  const enKeys = Object.keys(enMessages);

  for (const loc of locales) {
    const file = join(localesDir, loc, 'messages.json');
    const messages = JSON.parse(readFileSync(file, 'utf8'));

    const name = messages.extName?.message ?? '';
    const desc = messages.extDescription?.message ?? '';

    if (!name || name.length > MAX_NAME_LEN) {
      errors.push(`_locales/${loc}: extName length ${name.length} must be 1..${MAX_NAME_LEN}`);
    }
    if (!desc || desc.length > MAX_DESC_LEN) {
      errors.push(
        `_locales/${loc}: extDescription length ${desc.length} must be 1..${MAX_DESC_LEN}`
      );
    }

    const missing = enKeys.filter((k) => !messages[k]);
    if (missing.length > 0) {
      errors.push(`_locales/${loc}: missing ${missing.length} key(s): ${missing.join(', ')}`);
    }

    const empty = Object.entries(messages)
      .filter(([, v]) => !v?.message || !v.message.trim())
      .map(([k]) => k);
    if (empty.length > 0) {
      errors.push(`_locales/${loc}: empty message(s): ${empty.join(', ')}`);
    }
  }

  for (const entry of RUNTIME_ENTRIES) {
    if (!existsSync(join(rootDir, entry))) {
      errors.push(`Missing runtime entry: ${entry}`);
    }
  }

  if (target === CHROME_TARGET || target === EDGE_TARGET) {
    const sw = manifest.background?.service_worker;
    if (!sw || !existsSync(join(rootDir, sw))) {
      errors.push(`${target}: missing background.service_worker "${sw || ''}"`);
    }
    if (manifest.background?.scripts) {
      errors.push(`${target}: MV3 Chromium/Edge builds must not include background.scripts`);
    }
  }

  if (target === FIREFOX_TARGET) {
    const gecko = manifest.browser_specific_settings?.gecko;
    if (!gecko?.id) {
      errors.push('firefox: missing browser_specific_settings.gecko.id');
    }
    if (parseMajorVersion(gecko?.strict_min_version) < FIREFOX_MIN_DATA_CONSENT_VERSION) {
      errors.push(
        `firefox: strict_min_version must be >= ${FIREFOX_MIN_DATA_CONSENT_VERSION}.0 when data_collection_permissions is set`
      );
    }
    if (
      !Array.isArray(gecko?.data_collection_permissions?.required) ||
      gecko.data_collection_permissions.required.length === 0
    ) {
      errors.push('firefox: missing browser_specific_settings.gecko.data_collection_permissions');
    }
    const scripts = manifest.background?.scripts;
    if (!Array.isArray(scripts) || scripts.length === 0) {
      errors.push('firefox: missing background.scripts');
    } else {
      for (const rel of scripts) {
        if (!existsSync(join(rootDir, rel))) {
          errors.push(`firefox: background.scripts entry does not exist: ${rel}`);
        }
      }
      if (scripts[scripts.length - 1] !== 'src/background/service-worker.js') {
        errors.push('firefox: background.scripts must end with src/background/service-worker.js');
      }
    }
    if (manifest.background?.service_worker) {
      errors.push('firefox: AMO build must use background.scripts without background.service_worker');
    }
    const swSource = readFileSync(join(rootDir, 'src/background/service-worker.js'), 'utf8');
    if (
      swSource.includes('importScripts(') &&
      !/typeof\s+importScripts\s*===?\s*['"]function['"]/.test(swSource)
    ) {
      errors.push(
        'firefox: service-worker.js calls importScripts() without guarding typeof importScripts === "function"'
      );
    }
  }

  return { manifest, errors };
}

function isExcludedEntry(srcPath) {
  const lower = srcPath.toLowerCase();
  return lower.endsWith('.svg') || lower.endsWith('.map') || lower.endsWith('.ds_store');
}

export function stageUnpackedTarget(target, outDir, { rootDir = DEFAULT_ROOT } = {}) {
  const { manifest, errors } = validateTarget(target, { rootDir });
  if (errors.length > 0) {
    throw new Error(`${target} validation failed:\n  - ${errors.join('\n  - ')}`);
  }

  const targetDir = outDir || join(rootDir, 'dist', target);
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  for (const entry of RUNTIME_ENTRIES) {
    if (entry === 'manifest.json') continue;
    cpSync(join(rootDir, entry), join(targetDir, entry), {
      recursive: true,
      filter: (src) => !isExcludedEntry(src),
    });
  }

  writeFileSync(join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { outDir: targetDir, manifest };
}

export function buildTargetZip(target, { rootDir = DEFAULT_ROOT, outDir } = {}) {
  const { outDir: stagedDir, manifest } = stageUnpackedTarget(target, outDir, { rootDir });
  const distDir = join(rootDir, 'dist');
  mkdirSync(distDir, { recursive: true });

  const zipName = `bgm-companion-${target}-v${manifest.version}.zip`;
  const zipPath = join(distDir, zipName);
  if (existsSync(zipPath)) rmSync(zipPath);

  const zipEntries = RUNTIME_ENTRIES.filter((e) => existsSync(join(stagedDir, e)));
  const args = ['-r', '-q', zipPath, ...zipEntries];
  for (const pat of EXCLUDE_GLOBS) {
    args.push('-x', pat);
  }
  execFileSync('zip', args, { cwd: stagedDir, stdio: 'inherit' });

  const size = statSync(zipPath).size;
  if (size > MAX_ZIP_BYTES) {
    throw new Error(`Archive ${zipName} is ${size} bytes, exceeding ${MAX_ZIP_BYTES} byte limit`);
  }

  return { stagedDir, zipPath, size, version: manifest.version };
}
