// Options page controller
let customPatterns = [];
let editingIndex = null;
let modalTriggerEl = null;

// Initialize
document.addEventListener('DOMContentLoaded', async () => {
  await loadTheme();
  await loadDevMode();
  await loadPatterns();
  await loadNotifSettings();
  await loadDisplaySettings();
  await loadShopThemeSetting();
  await loadGtinSetting();
  await loadPostGamePromptSetting();
  await loadLanguageSetting();
  setupTabs();
  setupEventListeners();
  renderCustomPatterns();
  await handleScrollTo();
});

async function loadTheme() {
  const { theme = 'dark' } = await chrome.storage.local.get('theme');
  document.body.classList.toggle('light', theme === 'light');
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.theme) {
      document.body.classList.toggle('light', changes.theme.newValue === 'light');
    }
  });
}

async function handleScrollTo() {
  const { optionsScrollTo } = await chrome.storage.session.get('optionsScrollTo');
  if (!optionsScrollTo) return;
  await chrome.storage.session.remove('optionsScrollTo');

  const target = document.getElementById(optionsScrollTo);
  if (!target) return;

  const tabName = target.closest('.tab-content')?.id?.replace('-tab', '');
  if (tabName) {
    const btn = document.querySelector(`.tab-btn[data-tab="${tabName}"]`);
    if (btn) btn.click();
  }
  setTimeout(() => {
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
  }, 50);
}

async function loadDevMode() {
  const { bgmDevMode = false } = await chrome.storage.local.get('bgmDevMode');
  document.body.classList.toggle('dev-mode', bgmDevMode);
  const toggle = document.getElementById('dev-mode-toggle');
  if (toggle) toggle.checked = bgmDevMode;

  // The Custom Patterns tab is the default active tab in markup but is gated
  // behind dev mode. If the user opens options without dev mode on, switch
  // the active tab to Notifications so they don't land on a hidden surface.
  if (!bgmDevMode) {
    const customBtn = document.querySelector('.tab-btn[data-tab="custom"]');
    const customPanel = document.getElementById('custom-tab');
    if (customBtn && customBtn.classList.contains('active')) {
      customBtn.classList.remove('active');
      customBtn.setAttribute('aria-selected', 'false');
      customBtn.setAttribute('tabindex', '-1');
      customPanel.classList.remove('active');
      const notifBtn = document.querySelector('.tab-btn[data-tab="notifications"]');
      const notifPanel = document.getElementById('notifications-tab');
      if (notifBtn && notifPanel) {
        notifBtn.classList.add('active');
        notifBtn.setAttribute('aria-selected', 'true');
        notifBtn.setAttribute('tabindex', '0');
        notifPanel.classList.add('active');
      }
    }
  }
}

// Setup tab switching
function setupTabs() {
  const tabButtons = [...document.querySelectorAll('.tab-btn')];
  const tabContents = [...document.querySelectorAll('.tab-content')];

  function activateTab(button, { focus = false } = {}) {
    const tabName = button.dataset.tab;
    tabButtons.forEach((btn) => {
      const isActive = btn === button;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.setAttribute('tabindex', isActive ? '0' : '-1');
    });
    tabContents.forEach((content) => content.classList.remove('active'));
    document.getElementById(`${tabName}-tab`)?.classList.add('active');
    if (focus) button.focus();
  }

  tabButtons.forEach((button) => {
    button.addEventListener('click', () => activateTab(button));
    button.addEventListener('keydown', (e) => {
      const visibleTabs = tabButtons.filter(
        (btn) => !btn.classList.contains('dev-only') || document.body.classList.contains('dev-mode')
      );
      const idx = visibleTabs.indexOf(button);
      if (idx === -1) return;
      let nextIdx = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        nextIdx = (idx + 1) % visibleTabs.length;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        nextIdx = (idx - 1 + visibleTabs.length) % visibleTabs.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = visibleTabs.length - 1;
      }
      if (nextIdx === null) return;
      e.preventDefault();
      activateTab(visibleTabs[nextIdx], { focus: true });
    });
  });
}

// ── Notifications settings ──

// Reads the current UI locale override from chrome.storage.local (the same key
// the bgmI18n module writes to via setLocale). An empty value means "auto" —
// fall back to the browser default.
async function loadLanguageSetting() {
  const sel = document.getElementById('ui-language');
  if (!sel) return;
  const { bgmUiLocale = '' } = await chrome.storage.local.get('bgmUiLocale');
  sel.value = bgmUiLocale || '';
}

// Apply a new UI locale. Persists locally via bgmI18n (which also re-applies
// translations on the current page) and, if the user is logged in, mirrors
// the choice into their BGM web profile so /api/me on the next popup open
// returns the same value (otherwise syncUiLocaleFromUser would overwrite the
// local override on every popup open).
//
// Logged-out push: silently ignored (401 swallowed) — the local override
// still applies, which is the correct behavior pre-login.
async function applyLanguageChange(locale) {
  if (window.bgmI18n && typeof window.bgmI18n.setLocale === 'function') {
    await window.bgmI18n.setLocale(locale || null);
  } else {
    if (locale) {
      await chrome.storage.local.set({ bgmUiLocale: locale });
    } else {
      await chrome.storage.local.remove('bgmUiLocale');
    }
  }

  renderCustomPatterns();

  if (!locale) return; // "auto" — nothing to push to the server.

  try {
    await BgmClient.updatePreferences({ preferred_language: locale });
  } catch (err) {
    console.warn('Failed to sync preferred_language to BGM profile:', err);
  }
}

async function loadDisplaySettings() {
  const { catalogDisplayMode = 'badge' } = await chrome.storage.local.get('catalogDisplayMode');
  document.getElementById('catalog-display-mode').value = catalogDisplayMode;
  const analyticsToggle = document.getElementById('analytics-opt-in');
  if (analyticsToggle) {
    const { analyticsOptIn = false } = await chrome.storage.local.get('analyticsOptIn');
    analyticsToggle.checked = analyticsOptIn === true;
    analyticsToggle.addEventListener('change', (e) => {
      chrome.storage.local.set({ analyticsOptIn: e.target.checked });
    });
  }
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.catalogDisplayMode) {
      document.getElementById('catalog-display-mode').value =
        changes.catalogDisplayMode.newValue === 'inline' ? 'inline' : 'badge';
    }
  });
}

function normalizeShopThemeValue(val) {
  return val === 'dark' || val === 'follow-system' || val === 'auto' ? val : 'auto';
}

async function loadShopThemeSetting() {
  const sel = document.getElementById('shop-theme-mode');
  if (!sel) return;
  const { shopTheme = 'auto' } = await chrome.storage.local.get('shopTheme');
  sel.value = normalizeShopThemeValue(shopTheme);
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.shopTheme) {
      sel.value = normalizeShopThemeValue(changes.shopTheme.newValue);
    }
  });
}

async function loadGtinSetting() {
  const toggle = document.getElementById('gtin-enrichment-toggle');
  if (!toggle) return;
  const { gtinEnrichmentEnabled = true } = await chrome.storage.local.get('gtinEnrichmentEnabled');
  toggle.checked = gtinEnrichmentEnabled !== false;
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.gtinEnrichmentEnabled) {
      toggle.checked = changes.gtinEnrichmentEnabled.newValue !== false;
    }
  });
}

async function loadPostGamePromptSetting() {
  const toggle = document.getElementById('post-game-prompt-toggle');
  if (!toggle) return;
  const { postGamePromptEnabled = true } = await chrome.storage.local.get('postGamePromptEnabled');
  toggle.checked = postGamePromptEnabled !== false;
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.postGamePromptEnabled) {
      toggle.checked = changes.postGamePromptEnabled.newValue !== false;
    }
  });
}

async function loadNotifSettings() {
  const { newsNotifEnabled = true } = await chrome.storage.local.get('newsNotifEnabled');
  document.getElementById('notif-news').checked = newsNotifEnabled;

  const { msgBadgeEnabled = true } = await chrome.storage.local.get('msgBadgeEnabled');
  document.getElementById('notif-messages').checked = msgBadgeEnabled;

  const { friendReqNotifEnabled = true } = await chrome.storage.local.get('friendReqNotifEnabled');
  document.getElementById('notif-friend-req').checked = friendReqNotifEnabled;

  const { matchNotifEnabled = true } = await chrome.storage.local.get('matchNotifEnabled');
  document.getElementById('notif-match').checked = matchNotifEnabled;

  const { playInviteNotifEnabled = true } =
    await chrome.storage.local.get('playInviteNotifEnabled');
  const playInviteEl = document.getElementById('notif-play-invite');
  if (playInviteEl) playInviteEl.checked = playInviteNotifEnabled;
}

// Setup event listeners
function setupEventListeners() {
  // Language selector
  const langSel = document.getElementById('ui-language');
  if (langSel) {
    langSel.addEventListener('change', (e) => {
      applyLanguageChange(e.target.value);
    });
  }

  document.getElementById('catalog-display-mode').addEventListener('change', (e) => {
    chrome.storage.local.set({ catalogDisplayMode: e.target.value });
  });

  const shopThemeSel = document.getElementById('shop-theme-mode');
  if (shopThemeSel) {
    shopThemeSel.addEventListener('change', (e) => {
      chrome.storage.local.set({
        shopTheme: normalizeShopThemeValue(e.target.value),
      });
    });
  }

  const gtinToggle = document.getElementById('gtin-enrichment-toggle');
  if (gtinToggle) {
    gtinToggle.addEventListener('change', (e) => {
      chrome.storage.local.set({ gtinEnrichmentEnabled: e.target.checked });
    });
  }

  const postGameToggle = document.getElementById('post-game-prompt-toggle');
  if (postGameToggle) {
    postGameToggle.addEventListener('change', (e) => {
      chrome.storage.local.set({ postGamePromptEnabled: e.target.checked });
    });
  }

  const refreshBtn = document.getElementById('refresh-profiles-btn');
  const refreshStatus = document.getElementById('refresh-profiles-status');
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    refreshStatus.textContent = '';
    let res;
    try {
      res = await chrome.runtime.sendMessage({ action: 'refreshProfiles' });
    } catch {
      res = null;
    }
    refreshStatus.textContent = chrome.i18n.getMessage(
      res?.success ? 'optionsProfilesDone' : 'optionsProfilesFailed'
    );
    refreshBtn.disabled = false;
  });

  // Notifications toggles
  document.getElementById('notif-news').addEventListener('change', async (e) => {
    await chrome.storage.local.set({ newsNotifEnabled: e.target.checked });
    if (e.target.checked) {
      chrome.runtime.sendMessage({ action: 'pollNews' }).catch(() => {});
    }
  });

  document.getElementById('notif-messages').addEventListener('change', async (e) => {
    await chrome.storage.local.set({ msgBadgeEnabled: e.target.checked });
    chrome.runtime.sendMessage({ action: 'pollMessages' }).catch(() => {});
  });

  document.getElementById('notif-friend-req').addEventListener('change', async (e) => {
    await chrome.storage.local.set({ friendReqNotifEnabled: e.target.checked });
    if (e.target.checked) {
      chrome.runtime.sendMessage({ action: 'pollFriendRequests' }).catch(() => {});
    }
  });

  document.getElementById('notif-match').addEventListener('change', async (e) => {
    await chrome.storage.local.set({ matchNotifEnabled: e.target.checked });
    if (e.target.checked) {
      chrome.runtime.sendMessage({ action: 'pollMatches' }).catch(() => {});
    }
  });

  document.getElementById('notif-play-invite')?.addEventListener('change', async (e) => {
    await chrome.storage.local.set({ playInviteNotifEnabled: e.target.checked });
    if (e.target.checked) {
      chrome.runtime.sendMessage({ action: 'pollPlayInvitations' }).catch(() => {});
    }
  });

  // Custom pattern actions
  document.getElementById('add-pattern-btn').addEventListener('click', () => openModal());
  document.getElementById('import-btn').addEventListener('click', handleImport);
  document.getElementById('export-btn').addEventListener('click', handleExport);

  // Modal actions
  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('cancel-btn').addEventListener('click', closeModal);
  document.getElementById('pattern-form').addEventListener('submit', handleFormSubmit);

  // Developer mode toggle
  document.getElementById('dev-mode-toggle').addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    await chrome.storage.local.set({ bgmDevMode: enabled });
    document.body.classList.toggle('dev-mode', enabled);
    if (!enabled) {
      const customTab = document.getElementById('custom-tab');
      if (customTab.classList.contains('active')) {
        document.querySelector('.tab-btn[data-tab="notifications"]').click();
      }
    }
  });
}

// Load patterns from storage
async function loadPatterns() {
  try {
    const result = await chrome.storage.local.get('customPatterns');
    customPatterns = result.customPatterns || [];
  } catch (error) {
    console.error('Error loading patterns:', error);
  }
}

// Render custom patterns
function renderCustomPatterns() {
  const list = document.getElementById('custom-list');
  const empty = document.getElementById('custom-empty');

  if (customPatterns.length === 0) {
    list.innerHTML = '';
    empty.style.display = 'block';
    return;
  }

  empty.style.display = 'none';
  list.innerHTML = '';

  customPatterns.forEach((pattern, index) => {
    const card = createPatternCard(pattern, index);
    list.appendChild(card);
  });
}

// Create pattern card element
function createPatternCard(pattern, index) {
  const card = document.createElement('div');
  card.className = 'pattern-card';

  const header = document.createElement('div');
  header.className = 'pattern-header';

  const info = document.createElement('div');
  info.className = 'pattern-info';
  info.innerHTML = `
    <h3>${escapeHtml(pattern.name)}</h3>
    <div class="pattern-domain">${escapeHtml(pattern.domain)}</div>
  `;

  header.appendChild(info);

  const actions = document.createElement('div');
  actions.className = 'pattern-actions';

  const editLabel = chrome.i18n.getMessage('optionsCardEdit') || 'Edit';
  const deleteLabel = chrome.i18n.getMessage('optionsCardDelete') || 'Delete';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'icon-btn';
  editBtn.textContent = editLabel;
  editBtn.setAttribute('aria-label', `${editLabel} ${pattern.name}`);
  editBtn.addEventListener('click', () => editPattern(index));

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'icon-btn delete';
  deleteBtn.textContent = deleteLabel;
  deleteBtn.setAttribute('aria-label', `${deleteLabel} ${pattern.name}`);
  deleteBtn.addEventListener('click', () => deletePattern(index));

  actions.appendChild(editBtn);
  actions.appendChild(deleteBtn);
  header.appendChild(actions);

  card.appendChild(header);

  const details = document.createElement('div');
  details.className = 'pattern-details';
  // data_source profiles (e.g. next_data) have no CSS selector — show the
  // strategy + items_path instead so the card stays informative.
  if (pattern.data_source === 'next_data') {
    const itemsPath = pattern.next_data?.items_path;
    const itemsPathStr = Array.isArray(itemsPath) ? itemsPath.join(' | ') : itemsPath || '';
    details.innerHTML = `
      <div class="pattern-row">
        <span class="pattern-label">${chrome.i18n.getMessage('optionsCardStrategy')}</span>
        <span class="pattern-value">${chrome.i18n.getMessage('optionsCardStrategyNextData')}</span>
      </div>
      <div class="pattern-row">
        <span class="pattern-label">${chrome.i18n.getMessage('optionsCardItemsPath')}</span>
        <span class="pattern-value">${escapeHtml(itemsPathStr)}</span>
      </div>
    `;
  } else {
    details.innerHTML = `
      <div class="pattern-row">
        <span class="pattern-label">${chrome.i18n.getMessage('optionsCardSelector')}</span>
        <span class="pattern-value">${escapeHtml(pattern.selector || '')}</span>
      </div>
    `;
  }

  if (pattern.filters) {
    if (pattern.filters.exclude && pattern.filters.exclude.length > 0) {
      details.innerHTML += `
        <div class="pattern-row">
          <span class="pattern-label">${chrome.i18n.getMessage('optionsCardExclude')}</span>
          <span class="pattern-value">${escapeHtml(pattern.filters.exclude.join(', '))}</span>
        </div>
      `;
    }
    if (pattern.filters.include && pattern.filters.include.length > 0) {
      details.innerHTML += `
        <div class="pattern-row">
          <span class="pattern-label">${chrome.i18n.getMessage('optionsCardInclude')}</span>
          <span class="pattern-value">${escapeHtml(pattern.filters.include.join(', '))}</span>
        </div>
      `;
    }
  }

  card.appendChild(details);
  return card;
}

// Modal management
function getModalFocusables(modal) {
  return [
    ...modal.querySelectorAll(
      'button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
    ),
  ].filter((el) => {
    if (el.getAttribute('aria-hidden') === 'true') return false;
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
    return !style || (style.display !== 'none' && style.visibility !== 'hidden');
  });
}

function handleModalKeydown(e) {
  const modal = document.getElementById('pattern-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeModal();
    return;
  }
  if (e.key === 'Tab') {
    const focusables = getModalFocusables(modal);
    if (!focusables.length) return;
    const idx = focusables.indexOf(document.activeElement);
    if (e.shiftKey && (idx <= 0 || idx === -1)) {
      e.preventDefault();
      focusables[focusables.length - 1].focus();
    } else if (!e.shiftKey && (idx === focusables.length - 1 || idx === -1)) {
      e.preventDefault();
      focusables[0].focus();
    }
  }
}

function openModal(index = null) {
  const modal = document.getElementById('pattern-modal');
  const title = document.getElementById('modal-title');
  const form = document.getElementById('pattern-form');

  modalTriggerEl = document.activeElement;
  editingIndex = index;

  if (index !== null) {
    // Edit mode
    title.textContent = chrome.i18n.getMessage('optionsModalEditTitle');
    const pattern = customPatterns[index];
    populateForm(pattern);
  } else {
    // Add mode
    title.textContent = chrome.i18n.getMessage('optionsModalAddTitle');
    form.reset();
    document.getElementById('trim-input').checked = true;
    document.getElementById('dedupe-input').checked = true;
  }

  modal.classList.remove('hidden');
  document.addEventListener('keydown', handleModalKeydown);
  const firstInput = document.getElementById('domain-input') || getModalFocusables(modal)[0];
  firstInput?.focus?.();
}

function closeModal() {
  const modal = document.getElementById('pattern-modal');
  modal.classList.add('hidden');
  document.removeEventListener('keydown', handleModalKeydown);
  editingIndex = null;
  const trigger = modalTriggerEl;
  modalTriggerEl = null;
  if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
    trigger.focus();
  } else {
    document.getElementById('add-pattern-btn')?.focus?.();
  }
}

// Populate form with pattern data
function populateForm(pattern) {
  document.getElementById('domain-input').value = pattern.domain;
  document.getElementById('name-input').value = pattern.name;
  document.getElementById('selector-input').value = pattern.selector;

  if (pattern.filters) {
    if (pattern.filters.exclude) {
      document.getElementById('exclude-input').value = pattern.filters.exclude.join(', ');
    }
    if (pattern.filters.include) {
      document.getElementById('include-input').value = pattern.filters.include.join(', ');
    }
    document.getElementById('trim-input').checked = pattern.filters.trim !== false;
    document.getElementById('dedupe-input').checked = pattern.filters.deduplicate !== false;
  }
}

// Handle form submission
async function handleFormSubmit(e) {
  e.preventDefault();

  const pattern = {
    domain: document.getElementById('domain-input').value.trim(),
    name: document.getElementById('name-input').value.trim(),
    selector: document.getElementById('selector-input').value.trim(),
    filters: {
      exclude: parseCommaSeparated(document.getElementById('exclude-input').value),
      include: parseCommaSeparated(document.getElementById('include-input').value),
      trim: document.getElementById('trim-input').checked,
      deduplicate: document.getElementById('dedupe-input').checked,
    },
  };

  // Set include to null if empty
  if (pattern.filters.include.length === 0) {
    pattern.filters.include = null;
  }

  if (editingIndex !== null) {
    // Update existing
    customPatterns[editingIndex] = pattern;
  } else {
    // Add new
    customPatterns.push(pattern);
  }

  // Save to storage
  await saveCustomPatterns();

  // Update UI
  renderCustomPatterns();
  closeModal();

  // Notify background to reload
  chrome.runtime.sendMessage({ action: 'reloadPatterns' });
}

// Edit pattern
function editPattern(index) {
  openModal(index);
}

// Delete pattern
async function deletePattern(index) {
  if (!confirm(chrome.i18n.getMessage('optionsConfirmDelete'))) {
    return;
  }

  customPatterns.splice(index, 1);
  await saveCustomPatterns();
  renderCustomPatterns();

  // Notify background to reload
  chrome.runtime.sendMessage({ action: 'reloadPatterns' });
}

// Save custom patterns to storage
async function saveCustomPatterns() {
  try {
    await chrome.storage.local.set({ customPatterns });
  } catch (error) {
    console.error('Error saving patterns:', error);
    alert(chrome.i18n.getMessage('optionsSavePatternsFailed'));
  }
}

// Handle import
async function handleImport() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';

  input.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    try {
      const text = await file.text();
      const imported = JSON.parse(text);

      if (!Array.isArray(imported)) {
        alert(chrome.i18n.getMessage('optionsImportInvalidArray'));
        return;
      }

      // Validate patterns: every pattern needs domain + name + either a CSS
      // selector (DOM scrape) or a data_source descriptor (e.g. next_data).
      for (const pattern of imported) {
        const hasSelector = typeof pattern.selector === 'string';
        const hasDataSource =
          pattern.data_source === 'next_data' && pattern.next_data && pattern.next_data.items_path;
        if (!pattern.domain || !pattern.name || (!hasSelector && !hasDataSource)) {
          alert(chrome.i18n.getMessage('optionsImportInvalidPattern'));
          return;
        }
      }

      // Merge with existing (don't overwrite)
      customPatterns = [...customPatterns, ...imported];
      await saveCustomPatterns();
      renderCustomPatterns();

      chrome.runtime.sendMessage({ action: 'reloadPatterns' });
      alert(chrome.i18n.getMessage('optionsImportSuccess', [String(imported.length)]));
    } catch (error) {
      console.error('Import error:', error);
      alert(chrome.i18n.getMessage('optionsImportFailed', [error.message]));
    }
  });

  input.click();
}

// Handle export
function handleExport() {
  if (customPatterns.length === 0) {
    alert(chrome.i18n.getMessage('optionsExportEmpty'));
    return;
  }

  const json = JSON.stringify(customPatterns, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = 'bgm-extractor-patterns.json';
  a.click();

  URL.revokeObjectURL(url);
}

// Parse comma-separated string to array
function parseCommaSeparated(str) {
  if (!str || !str.trim()) return [];
  return str
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// Escape HTML to prevent XSS
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
