import js from '@eslint/js';
import globals from 'globals';

export default [
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        normalizeName: 'readonly',
        buildCatalogTitleCandidates: 'readonly',
        catalogSearchTitle: 'readonly',
        isAmazonDomain: 'readonly',
        normalizeTitleVariants: 'readonly',
        sanitizeMissTitle: 'readonly',
        normalizeBgg: 'readonly',
        ratingTier: 'readonly',
        ratingFillPercent: 'readonly',
        pickDisplayRating: 'readonly',
        formatVoteCount: 'readonly',
        PatternMatcher: 'writable',
        ProfileEngine: 'readonly',
        ProfileExtractor: 'readonly',
        BgmClient: 'readonly',
        BgmGameCard: 'readonly',
        BgmBadge: 'readonly',
        BgmPostGameGuardrails: 'readonly',
        createBgmClient: 'readonly',
        createPlayImportController: 'readonly',
        YucataMapper: 'writable',
        module: 'readonly',
        importScripts: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_|^e$', caughtErrorsIgnorePattern: '^_' }],
      'no-console': 'off',
      'no-redeclare': ['error', { builtinGlobals: false }],
    },
  },
  {
    ignores: [
      'node_modules/',
      'docs/',
      'tests/',
      'tests-e2e/',
      'playwright-report/',
      'test-results/',
    ],
  },
];
