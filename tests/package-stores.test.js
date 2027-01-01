const { describe, test, expect } = require('@jest/globals');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const REPO_ROOT = resolve(__dirname, '..');
const STORES_CLI = join(REPO_ROOT, 'scripts/package-stores.mjs');

describe('Cross-browser store packaging (Chrome, Edge Add-ons, Firefox AMO)', () => {
  test('stores:check passes for chrome, edge, and firefox targets', () => {
    const out = execFileSync(process.execPath, [STORES_CLI, '--target', 'all', '--check'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(out).toContain('[chrome] pre-flight checks passed');
    expect(out).toContain('[edge] pre-flight checks passed');
    expect(out).toContain('[firefox] pre-flight checks passed');
  });

  test('stages edge and firefox manifests with correct MV3 background & gecko settings', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'bgm-pkg-test-'));
    try {
      const edgeDir = join(tmp, 'edge');
      execFileSync(
        process.execPath,
        [STORES_CLI, '--target', 'edge', '--unpacked', '--out-dir', edgeDir],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      const edgeManifest = JSON.parse(readFileSync(join(edgeDir, 'manifest.json'), 'utf8'));
      expect(edgeManifest.background).toEqual({
        service_worker: 'src/background/service-worker.js',
      });
      expect(edgeManifest.browser_specific_settings).toBeUndefined();

      const firefoxDir = join(tmp, 'firefox');
      execFileSync(
        process.execPath,
        [STORES_CLI, '--target', 'firefox', '--unpacked', '--out-dir', firefoxDir],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      const ffManifest = JSON.parse(readFileSync(join(firefoxDir, 'manifest.json'), 'utf8'));
      expect(ffManifest.background.service_worker).toBeUndefined();
      expect(Array.isArray(ffManifest.background.scripts)).toBe(true);
      expect(ffManifest.background.scripts.at(-1)).toBe('src/background/service-worker.js');
      for (const rel of ffManifest.background.scripts) {
        expect(existsSync(join(firefoxDir, rel))).toBe(true);
      }
      expect(ffManifest.browser_specific_settings.gecko.id).toBe(
        'bgm-toolbox@boardgamematcher.com'
      );
      expect(ffManifest.browser_specific_settings.gecko.strict_min_version).toBe('140.0');
      expect(ffManifest.browser_specific_settings.gecko.data_collection_permissions).toEqual({
        required: ['authenticationInfo', 'websiteActivity', 'websiteContent'],
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('service-worker.js guards importScripts for Firefox event-page compatibility', () => {
    const sw = readFileSync(join(REPO_ROOT, 'src/background/service-worker.js'), 'utf8');
    expect(sw).toMatch(/if\s*\(\s*typeof importScripts\s*===\s*['"]function['"]\s*\)/);
  });

  test('README documents the canonical Chrome Web Store install link without unpublished store links', () => {
    const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
    expect(readme).toContain(
      'https://chromewebstore.google.com/detail/podhanjnbbfcigeakhkoedohigpbgmch'
    );
    expect(readme).not.toContain('microsoftedge.microsoft.com');
    expect(readme).not.toContain('addons.mozilla.org/firefox/addon/');
  });

  test('bump-version.mjs updates manifest.json, package.json, package-lock.json, and popup.html in sync', () => {
    const { cpSync, mkdirSync } = require('node:fs');
    const bumpCli = join(REPO_ROOT, 'scripts/bump-version.mjs');
    const tmp = mkdtempSync(join(tmpdir(), 'bgm-ver-test-'));
    try {
      mkdirSync(join(tmp, 'src/popup'), { recursive: true });
      cpSync(join(REPO_ROOT, 'manifest.json'), join(tmp, 'manifest.json'));
      cpSync(join(REPO_ROOT, 'package.json'), join(tmp, 'package.json'));
      cpSync(join(REPO_ROOT, 'package-lock.json'), join(tmp, 'package-lock.json'));
      cpSync(join(REPO_ROOT, 'src/popup/popup.html'), join(tmp, 'src/popup/popup.html'));

      const out = execFileSync(process.execPath, [bumpCli, '9.8.7', '--root', tmp], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      expect(out).toContain('manifest.json, package.json, package-lock.json, src/popup/popup.html');
      expect(JSON.parse(readFileSync(join(tmp, 'manifest.json'), 'utf8')).version).toBe('9.8.7');
      expect(JSON.parse(readFileSync(join(tmp, 'package.json'), 'utf8')).version).toBe('9.8.7');
      const lock = JSON.parse(readFileSync(join(tmp, 'package-lock.json'), 'utf8'));
      expect(lock.version).toBe('9.8.7');
      expect(lock.packages[''].version).toBe('9.8.7');
      expect(readFileSync(join(tmp, 'src/popup/popup.html'), 'utf8')).toContain(
        'id="settings-version" class="inpopup-meta">v9.8.7<'
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
