'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const CANONICAL_TOKENS_REL = 'src/shared/bgm-tokens.css';
const LEGACY_TOKENS_REL = 'src/content/bgm-tokens.css';

const HEX_RE = /#[0-9a-fA-F]{3,8}\b/g;
const ROOT_BLOCK_RE = /:root\b/;
const IMPORTANT_RE = /!important\b/i;
const LIGHT_TOKEN_BLOCK_RE =
  /(?:^|\n)[^\n{}]*(?:\.light\b|\[data-theme=["']light["']\])[^\n{}]*\{[^}]*--[a-zA-Z0-9-]+\s*:/s;

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

function collectCssFiles(dir, rootDir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectCssFiles(full, rootDir, acc);
    } else if (entry.isFile() && entry.name.endsWith('.css')) {
      acc.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return acc;
}

function findCssViolations(relPath, rawCss) {
  const violations = [];
  const normalizedPath = relPath.replace(/\\/g, '/');
  if (normalizedPath === CANONICAL_TOKENS_REL) return violations;

  const css = stripCssComments(rawCss);
  const lines = css.split('\n');

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (ROOT_BLOCK_RE.test(line)) {
      violations.push(
        `${normalizedPath}:${lineNo}: duplicate :root selector (use ${CANONICAL_TOKENS_REL})`
      );
    }
    const isContentCss = normalizedPath.startsWith('src/content/');
    if (isContentCss && IMPORTANT_RE.test(line)) {
      violations.push(
        `${normalizedPath}:${lineNo}: !important forbidden in Shadow DOM content CSS`
      );
    }
    const sanitized = line.replace(/url\(\s*['"]?#[^)]+\)/gi, '');
    let match;
    HEX_RE.lastIndex = 0;
    while ((match = HEX_RE.exec(sanitized)) !== null) {
      violations.push(
        `${normalizedPath}:${lineNo}: hardcoded hex ${match[0]} outside ${CANONICAL_TOKENS_REL}`
      );
    }
  });

  if (LIGHT_TOKEN_BLOCK_RE.test(css)) {
    violations.push(
      `${normalizedPath}: redefines CSS custom properties inside .light (use ${CANONICAL_TOKENS_REL})`
    );
  }

  return violations;
}

function isCanonicalTokensModified(repoRoot) {
  try {
    const out = execFileSync('git', ['status', '--porcelain', '--', CANONICAL_TOKENS_REL], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

function runCheck(repoRoot = DEFAULT_ROOT, { strictSibling = false } = {}) {
  const errors = [];
  const canonicalPath = path.join(repoRoot, CANONICAL_TOKENS_REL);
  const legacyPath = path.join(repoRoot, LEGACY_TOKENS_REL);

  if (fs.existsSync(legacyPath)) {
    errors.push(`Legacy ${LEGACY_TOKENS_REL} still exists — remove it.`);
  }
  if (!fs.existsSync(canonicalPath)) {
    errors.push(`Missing canonical token file ${CANONICAL_TOKENS_REL}.`);
  } else {
    const tokensCss = fs.readFileSync(canonicalPath, 'utf8');
    if (!tokensCss.includes('GENERATED FROM web/design-tokens.json')) {
      errors.push(`${CANONICAL_TOKENS_REL} is missing the generated header.`);
    }
    const candidates = [
      path.resolve(repoRoot, '../web/design-tokens.json'),
      ...(path.basename(path.dirname(repoRoot)) === 'bgm-companion-extension-worktrees'
        ? [
            path.resolve(
              repoRoot,
              '../../web-worktrees',
              path.basename(repoRoot),
              'design-tokens.json'
            ),
          ]
        : []),
      path.resolve(repoRoot, '../../web/design-tokens.json'),
    ];
    const webTokensJson = candidates.find((p) => fs.existsSync(p));
    if (webTokensJson) {
      const sha = crypto.createHash('sha256').update(fs.readFileSync(webTokensJson)).digest('hex');
      if (!tokensCss.includes(`Source SHA-256: ${sha}`)) {
        if (strictSibling || isCanonicalTokensModified(repoRoot)) {
          errors.push(`${CANONICAL_TOKENS_REL} SHA-256 does not match ../web/design-tokens.json.`);
        } else {
          console.warn(
            `⚠ ${CANONICAL_TOKENS_REL} SHA-256 differs from sibling web/design-tokens.json (skipped: token file untouched; pass --strict-sibling to enforce).`
          );
        }
      }
    }
  }

  const cssFiles = collectCssFiles(path.join(repoRoot, 'src'), repoRoot).sort();
  for (const relPath of cssFiles) {
    const content = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
    errors.push(...findCssViolations(relPath, content));
  }

  return errors;
}

if (require.main === module) {
  const strictSibling = process.argv.includes('--strict-sibling');
  const errors = runCheck(DEFAULT_ROOT, { strictSibling });
  if (errors.length > 0) {
    console.error('Design token guard failed:');
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log('✓ Design token guard passed.');
}

module.exports = { findCssViolations, runCheck };
