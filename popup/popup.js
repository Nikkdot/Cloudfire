import {
  sha256Hex,
  normalizePattern,
  detectScopeSuggestion,
  deriveRuleLabel,
  isLocalFileUrl,
  findMatchingRule,
  formatRelockLabel
} from '../utils/core.js';

let state = null;
let secrets = null;
let activeUrl = '';
let selectedScope = 'exact';
let selectedPinMode = 'global';
let editingRuleId = null;
let ruleSearchQuery = '';

async function saveState() {
  await chrome.storage.local.set({ cloudfireState: state, cloudfireSecrets: secrets });
  chrome.runtime.sendMessage({ type: 'CF_NOTIFY_EVALUATE' }).catch(() => {});
}

function syncPopupBrandIcon(forceError = false) {
  const match = state && activeUrl ? findMatchingRule(activeUrl, state.rules) : null;
  const hasVisibleErr = Boolean(
    forceError ||
      document.getElementById('loginErr')?.textContent?.trim() ||
      document.getElementById('protectErr')?.textContent?.trim() ||
      document.getElementById('matchedErr')?.textContent?.trim() ||
      document.getElementById('manualErr')?.textContent?.trim()
  );
  const iconSrc = match || hasVisibleErr ? '../icons/protected48.png' : '../icons/icon48.png';
  const img = document.getElementById('brandIconImg');
  const fav = document.getElementById('popupFavicon');
  if (img && img.getAttribute('src') !== iconSrc) img.setAttribute('src', iconSrc);
  if (fav && fav.getAttribute('href') !== iconSrc) fav.setAttribute('href', iconSrc);
}

async function loadState() {
  const data = await chrome.storage.local.get(['cloudfireState', 'cloudfireSecrets']);
  state = data.cloudfireState;
  if (!state || !state.initialized) {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') });
    window.close();
    return null;
  }
  state.auditLog = Array.isArray(state.auditLog) ? state.auditLog : [];
  const rawSecrets = data.cloudfireSecrets || {};
  secrets = {
    panelPasswordHash: rawSecrets.panelPasswordHash || state.panelPasswordHash || '',
    globalPinHash: rawSecrets.globalPinHash || state.globalPinHash || '',
    customPinHashes: { ...(rawSecrets.customPinHashes || {}) }
  };
  document.documentElement.classList.toggle('dark', state.theme !== 'light');
  return state;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function addAudit(type, target, detail) {
  state.auditLog = [
    { id: 'evt-' + Date.now(), timestamp: Date.now(), type, target, detail },
    ...(state.auditLog || [])
  ].slice(0, 60);
}

function renderAudit() {
  const el = document.getElementById('auditList');
  if (!state.auditLog || state.auditLog.length === 0) {
    el.innerHTML = '<div class="muted" style="padding:12px 0;">No activity yet.</div>';
    return;
  }
  el.innerHTML = '';
  state.auditLog.slice(0, 25).forEach((evt) => {
    const row = document.createElement('div');
    row.className = 'rule-item';
    const time = new Date(evt.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    row.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:8px;">
        <strong style="font-size:11px;">${escapeHtml(evt.target)}</strong>
        <span class="muted mono">${escapeHtml(time)}</span>
      </div>
      <div class="muted">${escapeHtml(evt.detail)}</div>
    `;
    el.appendChild(row);
  });
}

function syncMatchedPinInputState() {
  const mode = document.getElementById('matchedPinMode').value;
  const input = document.getElementById('matchedCustomPin');
  input.disabled = mode === 'global';
  input.placeholder = mode === 'global' ? 'Uses Global PIN' : 'New passcode';
}

function renderActiveMatch() {
  const match = findMatchingRule(activeUrl, state.rules);
  const matchedBox = document.getElementById('activeMatchedBox');
  const builder = document.getElementById('protectBuilder');
  const editBox = document.getElementById('matchedEditBox');
  const matchedErr = document.getElementById('matchedErr');
  matchedErr.textContent = '';

  if (match) {
    matchedBox.classList.remove('hidden');
    builder.classList.add('hidden');
    const pinLabel = match.pinMode === 'custom' ? 'Custom PIN' : 'Global PIN';
    document.getElementById('matchedSummary').textContent =
      pinLabel + ' · ' + formatRelockLabel(match.relock);
    document.getElementById('matchedPinMode').value = match.pinMode;
    syncMatchedPinInputState();

    document.getElementById('matchedPinMode').onchange = () => {
      matchedErr.textContent = '';
      syncMatchedPinInputState();
      syncPopupBrandIcon();
    };

    document.getElementById('lockMatchedBtn').onclick = async () => {
      match.unlockedUntil = null;
      match.unlockedSessionNonce = null;
      addAudit('locked', match.label, 'Locked manually');
      await saveState();
      renderRules();
      renderAudit();
      syncPopupBrandIcon();
    };
    document.getElementById('changePinMatchedBtn').onclick = () => {
      matchedErr.textContent = '';
      editBox.classList.toggle('hidden');
    };
    document.getElementById('saveMatchedPinBtn').onclick = async () => {
      const mode = document.getElementById('matchedPinMode').value;
      const newPin = document.getElementById('matchedCustomPin').value.trim();
      if (mode === 'custom' && newPin.length < 2) {
        matchedErr.textContent = 'Enter at least 2 characters.';
        syncPopupBrandIcon(true);
        return;
      }
      matchedErr.textContent = '';
      match.pinMode = mode;
      if (mode === 'custom') {
        secrets.customPinHashes[match.id] = await sha256Hex(newPin);
      } else {
        delete secrets.customPinHashes[match.id];
      }
      document.getElementById('matchedCustomPin').value = '';
      editBox.classList.add('hidden');
      addAudit('pin_changed', match.label, 'Passcode updated');
      await saveState();
      renderActiveMatch();
      renderRules();
      renderAudit();
    };
    document.getElementById('expireMatchedBtn').onclick = async () => {
      match.expired = true;
      match.enabled = false;
      match.unlockedUntil = null;
      match.unlockedSessionNonce = null;
      addAudit('expired', match.label, 'Lock disabled');
      await saveState();
      renderActiveMatch();
      renderRules();
      renderAudit();
    };
  } else {
    matchedBox.classList.add('hidden');
    builder.classList.remove('hidden');
  }
  syncPopupBrandIcon();
}

function renderRules() {
  const list = document.getElementById('rulesList');
  const activeCount = state.rules.filter((r) => !r.expired && r.enabled).length;
  document.getElementById('ruleCount').textContent = String(activeCount);

  const q = ruleSearchQuery.trim().toLowerCase();
  const visibleRules = state.rules.filter(
    (r) => !q || r.label.toLowerCase().includes(q) || r.pattern.toLowerCase().includes(q)
  );

  if (visibleRules.length === 0) {
    list.innerHTML = '<div class="muted" style="padding:12px 0;">No rules yet.</div>';
    return;
  }
  list.innerHTML = '';
  visibleRules.forEach((rule) => {
    const row = document.createElement('div');
    row.className = 'rule-item';
    const scopeName = rule.scope === 'domain' ? 'Domain' : rule.scope === 'file' ? 'Local file' : 'This page';
    const pinName = rule.pinMode === 'custom' ? 'Custom' : 'Global PIN';
    const isOpen =
      !rule.expired &&
      rule.enabled &&
      rule.unlockedUntil !== null &&
      rule.unlockedUntil !== undefined &&
      (rule.unlockedUntil === -1 || Date.now() < rule.unlockedUntil);
    const extraState = rule.expired ? ' · Disabled' : !rule.enabled ? ' · Paused' : isOpen ? ' · Open' : '';
    const isEditing = editingRuleId === rule.id;

    row.innerHTML = `
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
        <div style="min-width:0;flex:1;">
          <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(rule.label)}</div>
          <div class="muted">${escapeHtml(scopeName)} &middot; ${escapeHtml(pinName)}${escapeHtml(extraState)}</div>
        </div>
        <div style="display:flex;gap:4px;">
          ${isOpen ? '<button class="btn btn-secondary btn-lock-one" style="height:26px;padding:0 8px;font-size:10px;">Lock</button>' : ''}
          <button class="btn btn-secondary btn-pin" style="height:26px;padding:0 8px;font-size:10px;">PIN</button>
          <button class="btn btn-secondary btn-toggle" style="height:26px;padding:0 8px;font-size:10px;">${rule.expired ? 'Enable' : 'Disable'}</button>
          <button class="btn btn-secondary btn-del" style="height:26px;padding:0 8px;font-size:10px;">Remove</button>
        </div>
      </div>
      ${isEditing ? `
        <div class="edit-box">
          <div class="row2">
            <select class="select edit-mode">
              <option value="global" ${rule.pinMode === 'global' ? 'selected' : ''}>Global PIN</option>
              <option value="custom" ${rule.pinMode === 'custom' ? 'selected' : ''}>Custom PIN</option>
            </select>
            <input class="input mono edit-pin" type="password" placeholder="${secrets.customPinHashes[rule.id] ? 'New passcode (optional)' : 'New passcode'}" ${rule.pinMode === 'global' ? 'disabled' : ''} />
          </div>
          <div class="row2">
            <input class="input mono edit-val" type="number" min="1" value="${Number(rule.relock?.value) || 15}" ${rule.relock?.unit === 'never' ? 'disabled' : ''} />
            <select class="select edit-unit">
              <option value="seconds" ${rule.relock?.unit === 'seconds' ? 'selected' : ''}>Seconds</option>
              <option value="minutes" ${rule.relock?.unit === 'minutes' ? 'selected' : ''}>Minutes</option>
              <option value="hours" ${rule.relock?.unit === 'hours' ? 'selected' : ''}>Hours</option>
              <option value="never" ${rule.relock?.unit === 'never' ? 'selected' : ''}>Until closed</option>
            </select>
          </div>
          <div class="err edit-err"></div>
          <button class="btn btn-primary edit-save" style="width:100%;height:30px;">Save changes</button>
        </div>
      ` : ''}
    `;

    const lockOneBtn = row.querySelector('.btn-lock-one');
    if (lockOneBtn) {
      lockOneBtn.addEventListener('click', async () => {
        rule.unlockedUntil = null;
        rule.unlockedSessionNonce = null;
        addAudit('locked', rule.label, 'Locked manually');
        await saveState();
        renderActiveMatch();
        renderRules();
        renderAudit();
      });
    }

    row.querySelector('.btn-pin').addEventListener('click', () => {
      editingRuleId = isEditing ? null : rule.id;
      renderRules();
    });

    if (isEditing) {
      const modeSel = row.querySelector('.edit-mode');
      const pinInput = row.querySelector('.edit-pin');
      const valInput = row.querySelector('.edit-val');
      const unitSel = row.querySelector('.edit-unit');
      const editErr = row.querySelector('.edit-err');

      modeSel.addEventListener('change', () => {
        pinInput.disabled = modeSel.value === 'global';
        editErr.textContent = '';
      });
      unitSel.addEventListener('change', () => {
        valInput.disabled = unitSel.value === 'never';
      });

      row.querySelector('.edit-save').addEventListener('click', async () => {
        const mode = modeSel.value;
        const newPin = pinInput.value.trim();
        const val = Math.max(1, Number(valInput.value) || 15);
        const unit = unitSel.value;
        if (mode === 'custom') {
          if (newPin.length > 0 && newPin.length < 2) {
            editErr.textContent = 'Passcode must be at least 2 characters.';
            syncPopupBrandIcon(true);
            return;
          }
          if (!secrets.customPinHashes[rule.id] && newPin.length < 2) {
            editErr.textContent = 'Enter a custom passcode.';
            syncPopupBrandIcon(true);
            return;
          }
        }
        editErr.textContent = '';
        rule.pinMode = mode;
        if (mode === 'custom' && newPin.length >= 2) {
          secrets.customPinHashes[rule.id] = await sha256Hex(newPin);
        } else if (mode === 'global') {
          delete secrets.customPinHashes[rule.id];
        }
        rule.relock = { value: val, unit };
        editingRuleId = null;
        addAudit('pin_changed', rule.label, 'Updated PIN or timer');
        await saveState();
        renderActiveMatch();
        renderRules();
        renderAudit();
      });
    }

    row.querySelector('.btn-toggle').addEventListener('click', async () => {
      if (rule.expired) {
        rule.expired = false;
        rule.enabled = true;
        rule.unlockedUntil = null;
        rule.unlockedSessionNonce = null;
        addAudit('locked', rule.label, 'Lock enabled');
      } else {
        rule.expired = true;
        rule.enabled = false;
        rule.unlockedUntil = null;
        rule.unlockedSessionNonce = null;
        addAudit('expired', rule.label, 'Lock disabled');
      }
      await saveState();
      renderActiveMatch();
      renderRules();
      renderAudit();
    });

    row.querySelector('.btn-del').addEventListener('click', async () => {
      state.rules = state.rules.filter((r) => r.id !== rule.id);
      delete secrets.customPinHashes[rule.id];
      await saveState();
      renderActiveMatch();
      renderRules();
    });

    list.appendChild(row);
  });
}

function updateScopeUI() {
  const isFile = isLocalFileUrl(activeUrl);
  document.getElementById('detectedType').textContent = isFile ? 'Local file' : 'Web URL';
  const scopeSeg = document.getElementById('scopeSeg');
  scopeSeg.style.display = isFile ? 'none' : 'grid';
  if (isFile) selectedScope = 'file';
  scopeSeg.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.scope === selectedScope);
  });
  document.getElementById('protectBtn').textContent =
    selectedScope === 'domain' ? 'Protect entire domain' : isFile ? 'Protect local file' : 'Protect this page';
}

function syncSettingsUI() {
  const sec = state.security || {};
  const relock = state.defaultRelock || { value: 15, unit: 'minutes' };
  document.getElementById('maxAttemptsSel').value = String(sec.maxAttempts ?? 5);
  document.getElementById('lockoutSecSel').value = String(sec.lockoutSeconds ?? 30);
  document.getElementById('idleLockSel').value = String(sec.idleLockMinutes ?? 5);
  document.getElementById('defaultRelockVal').value = String(relock.value || 15);
  document.getElementById('defaultRelockUnit').value = relock.unit || 'minutes';
  document.getElementById('defaultRelockVal').disabled = relock.unit === 'never';
  document.getElementById('maskTitleChk').checked = sec.maskTabTitle !== false;
  document.getElementById('allowExpireChk').checked = sec.allowExpireFromLockScreen !== false;
}

async function init() {
  if (!(await loadState())) return;

  const sess = await chrome.storage.session.get(['panelUnlocked']);
  const unlocked = Boolean(sess.panelUnlocked);
  document.getElementById('loginView').classList.toggle('hidden', unlocked);
  document.getElementById('mainView').classList.toggle('hidden', !unlocked);
  document.getElementById('lockAllBtn').classList.toggle('hidden', !unlocked);
  document.getElementById('lockPanelBtn').classList.toggle('hidden', !unlocked);

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeUrl = (tab && tab.url) || '';
  document.getElementById('activeUrlBox').textContent = activeUrl || 'No active URL';
  selectedScope = detectScopeSuggestion(activeUrl);
  const relockValEl = document.getElementById('relockVal');
  const relockUnitEl = document.getElementById('relockUnit');
  relockValEl.value = state.defaultRelock?.value || 15;
  relockUnitEl.value = state.defaultRelock?.unit || 'minutes';
  relockValEl.disabled = relockUnitEl.value === 'never';
  relockUnitEl.addEventListener('change', () => {
    relockValEl.disabled = relockUnitEl.value === 'never';
  });

  updateScopeUI();
  renderActiveMatch();
  renderRules();
  syncSettingsUI();
  renderAudit();

  document.getElementById('mainTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const target = btn.dataset.tab;
    document.querySelectorAll('#mainTabs button').forEach((b) => b.classList.toggle('active', b === btn));
    document.getElementById('tabProtect').classList.toggle('hidden', target !== 'protect');
    document.getElementById('tabRules').classList.toggle('hidden', target !== 'rules');
    document.getElementById('tabSettings').classList.toggle('hidden', target !== 'settings');
    document.getElementById('tabAudit').classList.toggle('hidden', target !== 'audit');
    document.getElementById('tabCreator').classList.toggle('hidden', target !== 'creator');
  });

  document.getElementById('themeBtn').addEventListener('click', async () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    await saveState();
    document.documentElement.classList.toggle('dark', state.theme === 'dark');
  });

  document.getElementById('lockAllBtn').addEventListener('click', async () => {
    state.rules.forEach((r) => {
      r.unlockedUntil = null;
      r.unlockedSessionNonce = null;
    });
    addAudit('locked', 'All rules', 'Locked manually');
    await saveState();
    renderActiveMatch();
    renderRules();
    renderAudit();
  });

  document.getElementById('lockPanelBtn').addEventListener('click', async () => {
    await chrome.storage.session.set({ panelUnlocked: false });
    window.close();
  });

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('loginErr');
    const lockData = await chrome.storage.local.get(['cfPanelLock']);
    const lockInfo = lockData.cfPanelLock || { fails: 0, until: 0 };
    if (lockInfo.until && Date.now() < lockInfo.until) {
      errEl.textContent = 'Too many attempts. Wait ' + Math.ceil((lockInfo.until - Date.now()) / 1000) + 's.';
      syncPopupBrandIcon(true);
      return;
    }
    const pw = document.getElementById('loginPassword').value;
    if ((await sha256Hex(pw)) === secrets.panelPasswordHash) {
      await chrome.storage.local.set({ cfPanelLock: { fails: 0, until: 0 } });
      await chrome.storage.session.set({ panelUnlocked: true });
      location.reload();
    } else {
      const nextFails = (lockInfo.fails || 0) + 1;
      if (nextFails >= 5) {
        const until = Date.now() + 30000;
        await chrome.storage.local.set({ cfPanelLock: { fails: 0, until } });
        errEl.textContent = 'Too many attempts. Locked for 30s.';
      } else {
        await chrome.storage.local.set({ cfPanelLock: { fails: nextFails, until: 0 } });
        errEl.textContent = 'Incorrect password (' + (5 - nextFails) + ' left).';
      }
      syncPopupBrandIcon(true);
    }
  });

  document.getElementById('scopeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    selectedScope = btn.dataset.scope;
    updateScopeUI();
  });

  document.getElementById('pinSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    selectedPinMode = btn.dataset.pin;
    document.querySelectorAll('#pinSeg button').forEach((b) => {
      b.classList.toggle('active', b.dataset.pin === selectedPinMode);
    });
    document.getElementById('customPinWrap').classList.toggle('hidden', selectedPinMode !== 'custom');
    document.getElementById('protectErr').textContent = '';
    syncPopupBrandIcon();
  });

  document.getElementById('protectBtn').addEventListener('click', async () => {
    const err = document.getElementById('protectErr');
    err.textContent = '';
    if (!activeUrl || activeUrl.startsWith('chrome://') || activeUrl.startsWith('edge://') || activeUrl.startsWith('about:')) {
      err.textContent = 'Cannot lock internal browser pages.';
      syncPopupBrandIcon(true);
      return;
    }
    const customPin = document.getElementById('customPinInput').value.trim();
    if (selectedPinMode === 'custom' && customPin.length < 2) {
      err.textContent = 'Enter a custom PIN (at least 2 characters).';
      syncPopupBrandIcon(true);
      return;
    }

    const ruleId = 'rule-' + Date.now();
    if (selectedPinMode === 'custom') {
      secrets.customPinHashes[ruleId] = await sha256Hex(customPin);
    }

    const label = deriveRuleLabel(activeUrl, selectedScope);
    state.rules.unshift({
      id: ruleId,
      label,
      pattern: normalizePattern(activeUrl, selectedScope),
      rawInput: activeUrl,
      scope: selectedScope,
      pinMode: selectedPinMode,
      hint: document.getElementById('ruleHintInput').value.trim(),
      enabled: true,
      expired: false,
      relock: {
        value: Math.max(1, Number(relockValEl.value) || 15),
        unit: relockUnitEl.value
      },
      unlockedUntil: null,
      createdAt: Date.now()
    });

    document.getElementById('customPinInput').value = '';
    document.getElementById('ruleHintInput').value = '';
    addAudit('locked', label, 'Lock added');
    await saveState();
    renderActiveMatch();
    renderRules();
    renderAudit();
  });

  document.getElementById('manualUrlInput').addEventListener('input', (e) => {
    if (isLocalFileUrl(e.target.value)) {
      document.getElementById('manualScope').value = 'file';
    }
    document.getElementById('manualErr').textContent = '';
    syncPopupBrandIcon();
  });

  document.getElementById('manualPinMode').addEventListener('change', (e) => {
    document.getElementById('manualCustomPin').classList.toggle('hidden', e.target.value !== 'custom');
    document.getElementById('manualErr').textContent = '';
    syncPopupBrandIcon();
  });

  document.getElementById('ruleSearchInput').addEventListener('input', (e) => {
    ruleSearchQuery = e.target.value;
    renderRules();
  });

  document.getElementById('manualAddBtn').addEventListener('click', async () => {
    const manualErr = document.getElementById('manualErr');
    const raw = document.getElementById('manualUrlInput').value.trim();
    if (!raw) {
      manualErr.textContent = 'Enter a URL or file path.';
      syncPopupBrandIcon(true);
      return;
    }
    const scope = isLocalFileUrl(raw) ? 'file' : document.getElementById('manualScope').value;
    const pinMode = document.getElementById('manualPinMode').value;
    const cPin = document.getElementById('manualCustomPin').value.trim();
    if (pinMode === 'custom' && cPin.length < 2) {
      manualErr.textContent = 'Enter a custom PIN (at least 2 characters).';
      syncPopupBrandIcon(true);
      return;
    }
    manualErr.textContent = '';

    const ruleId = 'rule-' + Date.now();
    if (pinMode === 'custom') {
      secrets.customPinHashes[ruleId] = await sha256Hex(cPin);
    }

    const label = deriveRuleLabel(raw, scope);
    state.rules.unshift({
      id: ruleId,
      label,
      pattern: normalizePattern(raw, scope),
      rawInput: raw,
      scope,
      pinMode,
      enabled: true,
      expired: false,
      relock: state.defaultRelock || { value: 15, unit: 'minutes' },
      unlockedUntil: null,
      createdAt: Date.now()
    });
    document.getElementById('manualUrlInput').value = '';
    document.getElementById('manualCustomPin').value = '';
    addAudit('locked', label, 'Rule added');
    await saveState();
    renderActiveMatch();
    renderRules();
    renderAudit();
  });

  document.getElementById('savePanelPwBtn').addEventListener('click', async () => {
    const val = document.getElementById('newPanelPw').value.trim();
    const msgEl = document.getElementById('settingsMsg');
    if (val.length < 3) {
      msgEl.style.color = 'var(--warn)';
      msgEl.textContent = 'Panel password must be at least 3 characters.';
      syncPopupBrandIcon(true);
      return;
    }
    secrets.panelPasswordHash = await sha256Hex(val);
    document.getElementById('newPanelPw').value = '';
    addAudit('pin_changed', 'Extension panel', 'Panel password updated');
    await saveState();
    renderAudit();
    msgEl.style.color = 'var(--success)';
    msgEl.textContent = 'Panel password saved.';
    syncPopupBrandIcon();
  });

  document.getElementById('saveGlobalPinBtn').addEventListener('click', async () => {
    const val = document.getElementById('newGlobalPin').value.trim();
    const msgEl = document.getElementById('settingsMsg');
    if (val.length < 2) {
      msgEl.style.color = 'var(--warn)';
      msgEl.textContent = 'Global PIN must be at least 2 characters.';
      syncPopupBrandIcon(true);
      return;
    }
    secrets.globalPinHash = await sha256Hex(val);
    document.getElementById('newGlobalPin').value = '';
    addAudit('pin_changed', 'Global PIN', 'Global PIN updated');
    await saveState();
    renderAudit();
    msgEl.style.color = 'var(--success)';
    msgEl.textContent = 'Global PIN saved.';
    syncPopupBrandIcon();
  });

  const saveSecurityPrefs = async () => {
    const defUnit = document.getElementById('defaultRelockUnit').value;
    const defVal = Math.max(1, Number(document.getElementById('defaultRelockVal').value) || 15);
    document.getElementById('defaultRelockVal').disabled = defUnit === 'never';

    state.defaultRelock = { value: defVal, unit: defUnit };
    state.security = {
      maxAttempts: Number(document.getElementById('maxAttemptsSel').value),
      lockoutSeconds: Number(document.getElementById('lockoutSecSel').value),
      idleLockMinutes: Number(document.getElementById('idleLockSel').value),
      maskTabTitle: document.getElementById('maskTitleChk').checked,
      allowExpireFromLockScreen: document.getElementById('allowExpireChk').checked
    };
    relockValEl.value = String(defVal);
    relockUnitEl.value = defUnit;
    relockValEl.disabled = defUnit === 'never';

    await saveState();
    const msgEl = document.getElementById('settingsMsg');
    msgEl.style.color = 'var(--success)';
    msgEl.textContent = 'Settings saved.';
  };

  document.getElementById('maxAttemptsSel').addEventListener('change', saveSecurityPrefs);
  document.getElementById('lockoutSecSel').addEventListener('change', saveSecurityPrefs);
  document.getElementById('idleLockSel').addEventListener('change', saveSecurityPrefs);
  document.getElementById('defaultRelockVal').addEventListener('change', saveSecurityPrefs);
  document.getElementById('defaultRelockUnit').addEventListener('change', saveSecurityPrefs);
  document.getElementById('maskTitleChk').addEventListener('change', saveSecurityPrefs);
  document.getElementById('allowExpireChk').addEventListener('change', saveSecurityPrefs);

  document.getElementById('clearAuditBtn').addEventListener('click', async () => {
    state.auditLog = [];
    await saveState();
    renderAudit();
  });
}

init();
