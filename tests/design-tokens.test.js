const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { describe, test, expect } = require('@jest/globals');

const REPO_ROOT = path.resolve(__dirname, '..');

describe('Design System canonical tokens & fonts (BGM-1560)', () => {
  test('src/shared/bgm-tokens.css is generated from design-tokens.json and legacy src/content/bgm-tokens.css is removed', () => {
    const tokensPath = path.join(REPO_ROOT, 'src/shared/bgm-tokens.css');
    const legacyTokensPath = path.join(REPO_ROOT, 'src/content/bgm-tokens.css');

    expect(fs.existsSync(legacyTokensPath)).toBe(false);
    expect(fs.existsSync(tokensPath)).toBe(true);

    const css = fs.readFileSync(tokensPath, 'utf8');
    expect(css).toContain('/* GENERATED FROM web/design-tokens.json — DO NOT EDIT MANUALLY */');
    expect(css).toMatch(/\/\* Source SHA-256: [0-9a-f]{64} \*\//);
    expect(css).toContain(':root {');
    expect(css).toContain('--bgm-bg-surface: #1b2028;');
    expect(css).toContain('--bgm-amber: #f5a623;');
    expect(css).toContain('--bgm-amber: #a86200;');
    expect(css).toContain("--bgm-font-body: 'Archivo', system-ui, -apple-system, sans-serif;");
    expect(css).toContain('--bgm-radius-pill: 999px;');

    const webTokensJson = path.resolve(REPO_ROOT, '../web/design-tokens.json');
    if (fs.existsSync(webTokensJson)) {
      const expectedSha = crypto
        .createHash('sha256')
        .update(fs.readFileSync(webTokensJson))
        .digest('hex');
      expect(css).toContain(`/* Source SHA-256: ${expectedSha} */`);
    }
  });

  test('Archivo woff2 font and src/shared/fonts.css are bundled and linked in popup and options', () => {
    const fontFile = path.join(REPO_ROOT, 'src/shared/fonts/archivo-latin.woff2');
    const fontsCss = path.join(REPO_ROOT, 'src/shared/fonts.css');
    const popupHtml = fs.readFileSync(path.join(REPO_ROOT, 'src/popup/popup.html'), 'utf8');
    const optionsHtml = fs.readFileSync(path.join(REPO_ROOT, 'src/options/options.html'), 'utf8');

    expect(fs.existsSync(fontFile)).toBe(true);
    expect(fs.statSync(fontFile).size).toBeGreaterThan(20_000);
    expect(fs.existsSync(fontsCss)).toBe(true);

    const fontsContent = fs.readFileSync(fontsCss, 'utf8');
    expect(fontsContent).toContain("font-family: 'Archivo'");
    expect(fontsContent).toContain('./fonts/archivo-latin.woff2');

    expect(popupHtml).toContain('../shared/bgm-tokens.css');
    expect(popupHtml).toContain('../shared/fonts.css');
    expect(optionsHtml).toContain('../shared/bgm-tokens.css');
    expect(optionsHtml).toContain('../shared/fonts.css');
  });

  test('check-design-tokens guard catches duplicate :root, token overrides in .light, hardcoded hexes, and !important in content CSS', () => {
    const { findCssViolations, runCheck } = require('../scripts/check-design-tokens.cjs');

    expect(findCssViolations('src/popup/popup.css', ':root { --bgm-amber: #f5a623; }')).not.toEqual(
      []
    );
    expect(
      findCssViolations('src/options/options.css', 'body.light { --bg-base: #f4f5f7; }')
    ).not.toEqual([]);
    expect(
      findCssViolations(
        'src/popup/popup.css',
        '.light, [data-theme="light"] { --bgm-amber: #a86200; }'
      )
    ).not.toEqual([]);
    expect(findCssViolations('src/popup/popup.css', '.foo { color: #ff0000; }')).not.toEqual([]);
    expect(
      findCssViolations(
        'src/content/bgm-badge.css',
        '.badge { color: var(--bgm-amber) !important; }'
      )
    ).not.toEqual([]);

    // Component-scoped .light rule without token redefinition or hex is allowed
    expect(
      findCssViolations(
        'src/popup/popup.css',
        '.light .review-badge-unrecognised { background: rgba(0, 0, 0, 0.05); }'
      )
    ).toEqual([]);

    // Entire repository passes the design token guard
    expect(runCheck(REPO_ROOT)).toEqual([]);
  });
});
