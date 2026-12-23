#!/usr/bin/env node
/**
 * Syncs (or checks) retail match patterns and host_permissions in manifest.json
 * from patterns/built-in.json.
 *
 * Usage:
 *   node scripts/update-manifest-matches.js           # write manifest.json
 *   node scripts/update-manifest-matches.js --check   # exit 1 on drift
 *   npm run manifest:update
 *   npm run manifest:check
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const BGA_GAMEPANEL_MATCHES = [
  '*://boardgamearena.com/gamepanel*',
  '*://en.boardgamearena.com/gamepanel*',
  '*://*.yucata.de/*/GameInfo*',
  '*://*.yucata.de/GameInfo*',
  '*://*.boardgamegeek.com/boardgame/*',
];

// Domains whose url_pattern covers multiple TLDs or subdomain variants.
// Derived by reading the url_pattern regex in built-in.json.
// Extend this map whenever a profile's url_pattern adds a new TLD.
const MULTI_TLD = {
  'veepee.fr': [
    'veepee.fr',
    'veepee.de',
    'veepee.es',
    'veepee.it',
    'veepee.at',
    'veepee.lu',
    'veepee.nl',
    'veepee.be',
    'privalia.com',
  ],
  'amazon.com': [
    'amazon.com',
    'amazon.fr',
    'amazon.de',
    'amazon.co.uk',
    'amazon.es',
    'amazon.it',
    'amazon.nl',
    'amazon.se',
    'amazon.pl',
    'amazon.ca',
    'amazon.com.au',
    'amazon.co.jp',
    'amazon.be',
    'amazon.at',
    'amazon.com.mx',
    'amazon.com.br',
  ],
  'board-game.co.uk': ['board-game.co.uk', 'zatu.com'],
  'coolshop.dk': [
    'coolshop.dk',
    'coolshop.de',
    'coolshop.se',
    'coolshop.no',
    'coolshop.fi',
    'coolshop.nl',
    'coolshop.pl',
    'coolshop.is',
    'coolshop.co',
    'coolshop.com',
  ],
};

// Multi-TLD / multi-subdomain families (e.g. fr.veepee.be, es.privalia.com)
// require wildcard subdomain host permissions; single shops only need apex + www.
const WILDCARD_HOST_PERMISSION_DOMAINS = new Set(MULTI_TLD['veepee.fr']);

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

function loadProfiles(file) {
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, 'utf8')).profiles ?? [];
  } catch (e) {
    console.warn(`Warning: could not parse ${file}: ${e.message}`);
    return [];
  }
}

function expandDomains(profiles) {
  const domains = new Set();
  for (const p of profiles) {
    const domain = p?.domain;
    if (!domain) continue;
    const expanded = MULTI_TLD[domain];
    if (expanded) {
      for (const d of expanded) domains.add(d);
    } else {
      domains.add(domain);
    }
  }
  return [...domains].sort();
}

function profilesToMatchPatterns(profiles) {
  // *://*.domain/* matches domain itself and all subdomains (Chrome + Firefox MV3)
  return expandDomains(profiles).map((d) => `*://*.${d}/*`);
}

function stripHostPermission(entry) {
  return String(entry)
    .replace(/^https?:\/\/(\*\.)?(www\.)?/, '')
    .replace(/\/.*$/, '');
}

function computeRetailHostPermissions(profiles) {
  const overlayOrBadgeProfiles = profiles.filter(
    (p) =>
      Boolean(p?.catalog_badges) || p?.data_source === 'next_data' || Boolean(p?.product_overlay)
  );
  const perms = [];
  for (const d of expandDomains(overlayOrBadgeProfiles)) {
    if (WILDCARD_HOST_PERMISSION_DOMAINS.has(d)) {
      perms.push(`https://*.${d}/*`);
    } else {
      perms.push(`https://www.${d}/*`, `https://${d}/*`);
    }
  }
  return perms;
}

function computeExpectedManifestTargets(manifest, profiles) {
  const allRetailDomains = new Set(expandDomains(profiles));
  const allRetailMatches = profilesToMatchPatterns(profiles);
  const catalogBadgesMatches = profilesToMatchPatterns(
    profiles.filter((p) => Boolean(p?.catalog_badges) || p?.data_source === 'next_data')
  );
  const productOverlayMatches = profilesToMatchPatterns(
    profiles.filter((p) => Boolean(p?.product_overlay))
  );
  const gameOverlayMatches = [...productOverlayMatches, ...BGA_GAMEPANEL_MATCHES];

  const nonRetailHostPerms = (manifest.host_permissions || []).filter(
    (entry) => !allRetailDomains.has(stripHostPermission(entry))
  );
  const expectedHostPermissions = [
    ...nonRetailHostPerms,
    ...computeRetailHostPermissions(profiles),
  ];

  return {
    contentScriptTargets: [
      { script: 'src/content/content-script.js', matches: allRetailMatches },
      { script: 'src/content/wishlist-badge.js', matches: allRetailMatches },
      { script: 'src/content/catalog-badges.js', matches: catalogBadgesMatches },
      { script: 'src/content/game-overlay.js', matches: gameOverlayMatches },
    ],
    hostPermissions: expectedHostPermissions,
  };
}

function arraysEqual(a, b) {
  return (
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])
  );
}

function main() {
  const args = process.argv.slice(2);
  const isCheck = args.includes('--check');
  const profilesPath = getArgValue(args, '--profiles') || join(ROOT, 'patterns/built-in.json');
  const manifestPath = getArgValue(args, '--manifest') || join(ROOT, 'manifest.json');

  const profiles = loadProfiles(profilesPath);
  if (profiles.length === 0) {
    console.error(`No profiles found — check that ${profilesPath} exists and is non-empty.`);
    process.exit(1);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const { contentScriptTargets, hostPermissions } = computeExpectedManifestTargets(
    manifest,
    profiles
  );

  const drifts = [];
  for (const target of contentScriptTargets) {
    const cs = (manifest.content_scripts || []).find((entry) => entry.js?.includes(target.script));
    if (!cs) {
      drifts.push(`Missing content_scripts entry for ${target.script}`);
      continue;
    }
    if (!arraysEqual(cs.matches, target.matches)) {
      drifts.push(
        `${target.script} matches (${cs.matches?.length ?? 0} vs expected ${target.matches.length})`
      );
      if (!isCheck) {
        cs.matches = target.matches;
      }
    }
  }

  if (!arraysEqual(manifest.host_permissions, hostPermissions)) {
    drifts.push(
      `host_permissions (${manifest.host_permissions?.length ?? 0} vs expected ${hostPermissions.length})`
    );
    if (!isCheck) {
      manifest.host_permissions = hostPermissions;
    }
  }

  if (isCheck) {
    if (drifts.length > 0) {
      console.error('manifest.json is out of sync with patterns/built-in.json:');
      for (const d of drifts) console.error(`  - ${d}`);
      console.error('Run `npm run manifest:update` and commit manifest.json.');
      process.exit(1);
    }
    console.log('manifest.json is up to date with patterns/built-in.json.');
    return;
  }

  if (drifts.length === 0) {
    console.log('manifest.json is already up to date.');
    return;
  }

  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Updated manifest.json (${drifts.length} section(s): ${drifts.join(', ')})`);
}

main();
