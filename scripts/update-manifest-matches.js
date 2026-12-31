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
import '../src/lib/profile-engine.js';

const ProfileEngine = globalThis.ProfileEngine;

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const BGA_GAMEPANEL_MATCHES = [
  '*://boardgamearena.com/gamepanel*',
  '*://*.boardgamearena.com/gamepanel*',
  '*://*.yucata.de/*/GameInfo*',
  '*://*.yucata.de/GameInfo*',
  '*://boardgamegeek.com/boardgame/*',
  '*://*.boardgamegeek.com/boardgame/*',
];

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

function stripHostPermission(entry) {
  return String(entry)
    .replace(/^(?:\*|https?):\/\/(\*\.)?(www\.)?/, '')
    .replace(/\/.*$/, '');
}

function computeExpectedManifestTargets(manifest, profiles) {
  const allDerived = ProfileEngine.deriveManifestDomains(profiles);
  const allRetailDomains = new Set(allDerived.domains);
  const allRetailMatches = allDerived.matchPatterns;
  const catalogBadgesMatches = ProfileEngine.deriveManifestDomains(
    profiles.filter((p) => Boolean(p?.catalog_badges) || p?.data_source === 'next_data')
  ).matchPatterns;
  const gameOverlayMatches = [...allDerived.productOverlayMatches, ...BGA_GAMEPANEL_MATCHES];

  const overlayOrBadgeProfiles = profiles.filter(
    (p) => Boolean(p?.catalog_badges) || p?.data_source === 'next_data' || Boolean(p?.product_overlay)
  );
  const retailHostPermissions = ProfileEngine.deriveManifestDomains(
    overlayOrBadgeProfiles
  ).hostPermissions;

  const nonRetailHostPerms = (manifest.host_permissions || []).filter(
    (entry) => !allRetailDomains.has(stripHostPermission(entry))
  );
  const expectedHostPermissions = [...nonRetailHostPerms, ...retailHostPermissions];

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
