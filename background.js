import {
  sha256Hex,
  findMatchingRule,
  isRuleLocked,
  parseUrlSafe,
  relockToMs,
  formatRelockLabel
} from './utils/core.js';

const DEFAULT_STATE = {
  initialized: false,
  theme: 'dark',
  sessionNonce: '',
  defaultRelock: { value: 15, unit: 'minutes' },
  security: {
    maxAttempts: 5,
    lockoutSeconds: 30,
    idleLockMinutes: 5,
    maskTabTitle: true,
    allowExpireFromLockScreen: true
  },
  rules: [],
  auditLog: []
};

const DEFAULT_SECRETS = {
  panelPasswordHash: '',
  globalPinHash: '',
  customPinHashes: {}
};

function isInjectableUrl(url) {
  if (!url) return false;
  return (
    url.startsWith('http://') ||
    url.startsWith('https://') ||
    url.startsWith('file://')
  );
}

async function ensureSessionNonce() {
  const sess = await chrome.storage.session.get(['cfSessionNonce']);
  if (sess.cfSessionNonce) return sess.cfSessionNonce;
  const nonce = 'sess-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  await chrome.storage.session.set({ cfSessionNonce: nonce });
  return nonce;
}

async function getStateAndSecrets() {
  const [data, sessionNonce] = await Promise.all([
    chrome.storage.local.get(['cloudfireState', 'cloudfireSecrets']),
    ensureSessionNonce()
  ]);

  const rawState = data.cloudfireState || {};
  const merged = { ...DEFAULT_STATE, ...rawState };
  merged.security = { ...DEFAULT_STATE.security, ...(merged.security || {}) };
  merged.auditLog = Array.isArray(merged.auditLog) ? merged.auditLog : [];
  merged.rules = Array.isArray(merged.rules) ? merged.rules : [];
  merged.sessionNonce = sessionNonce;

  const rawSecrets = data.cloudfireSecrets || {};
  const secrets = {
    panelPasswordHash: rawSecrets.panelPasswordHash || rawState.panelPasswordHash || '',
    globalPinHash: rawSecrets.globalPinHash || rawState.globalPinHash || '',
    customPinHashes: { ...(rawSecrets.customPinHashes || {}) }
  };

  let migrated = false;
  if (rawState.panelPasswordHash || rawState.globalPinHash) {
    delete merged.panelPasswordHash;
    delete merged.globalPinHash;
    migrated = true;
  }
  merged.rules = merged.rules.map((r) => {
    if (r.customPinHash) {
      secrets.customPinHashes[r.id] = r.customPinHash;
      const cleanRule = { ...r };
      delete cleanRule.customPinHash;
      migrated = true;
      return cleanRule;
    }
    return r;
  });

  if (migrated || rawState.sessionNonce !== sessionNonce) {
    await chrome.storage.local.set({ cloudfireState: merged, cloudfireSecrets: secrets });
  }

  return { state: merged, secrets, sessionNonce };
}

let prehideSyncQueue = Promise.resolve();

function buildDynamicPrehidePatterns(state) {
  const webPatterns = new Set();
  let needsFile = false;

  if (!state || !state.initialized || !Array.isArray(state.rules)) {
    return { webPatterns: [], needsFile: false };
  }

  const now = Date.now();
  for (const rule of state.rules) {
    if (!rule || !rule.enabled || rule.expired) continue;
    if (!isRuleLocked(rule, now, state.sessionNonce)) continue;

    if (rule.scope === 'file') {
      needsFile = true;
      continue;
    }

    if (rule.scope === 'domain') {
      const host = String(rule.pattern || '')
        .toLowerCase()
        .replace(/^www\./, '')
        .split(':')[0]
        .trim();
      if (host && !/[\s/?#*]/.test(host)) {
        webPatterns.add('*://' + host + '/*');
        webPatterns.add('*://*.' + host + '/*');
      }
      continue;
    }

    const parsed = parseUrlSafe(rule.pattern);
    if (!parsed) continue;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host || /[\s/?#*]/.test(host)) continue;

    const pathPrefix =
      parsed.pathname && parsed.pathname !== '/'
        ? parsed.pathname.replace(/\/+$/, '')
        : '';
    if (pathPrefix) {
      webPatterns.add('*://' + host + pathPrefix + '*');
      webPatterns.add('*://www.' + host + pathPrefix + '*');
    } else {
      webPatterns.add('*://' + host + '/*');
      webPatterns.add('*://www.' + host + '/*');
    }
  }

  return { webPatterns: Array.from(webPatterns), needsFile };
}

function syncDynamicPrehide(state) {
  prehideSyncQueue = prehideSyncQueue.then(async () => {
    if (!chrome.scripting?.registerContentScripts) return;
    const cssFile = state?.theme === 'light' ? 'styles/prehide-light.css' : 'styles/prehide-dark.css';
    const { webPatterns, needsFile } = buildDynamicPrehidePatterns(state);

    try {
      await chrome.scripting.unregisterContentScripts({ ids: ['cf-prehide-web'] }).catch(() => {});
      if (webPatterns.length > 0) {
        await chrome.scripting.registerContentScripts([
          {
            id: 'cf-prehide-web',
            matches: webPatterns,
            css: [cssFile],
            runAt: 'document_start',
            allFrames: true,
            persistAcrossSessions: true
          }
        ]);
      }
    } catch {}

    try {
      await chrome.scripting.unregisterContentScripts({ ids: ['cf-prehide-file'] }).catch(() => {});
      if (needsFile) {
        await chrome.scripting.registerContentScripts([
          {
            id: 'cf-prehide-file',
            matches: ['file:///*'],
            css: [cssFile],
            runAt: 'document_start',
            allFrames: true,
            persistAcrossSessions: true
          }
        ]);
      }
    } catch {}
  });
  return prehideSyncQueue;
}

async function saveState(nextState, nextSecrets) {
  const payload = { cloudfireState: nextState };
  if (nextSecrets) payload.cloudfireSecrets = nextSecrets;
  await chrome.storage.local.set(payload);
  await syncDynamicPrehide(nextState);
}

function pushAudit(state, type, target, detail) {
  const event = {
    id: 'evt-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    timestamp: Date.now(),
    type,
    target,
    detail
  };
  state.auditLog = [event, ...(state.auditLog || [])].slice(0, 60);
}

async function configureIdleDetection(state) {
  const mins = Number(state.security?.idleLockMinutes || 0);
  if (mins > 0 && chrome.idle?.setDetectionInterval) {
    chrome.idle.setDetectionInterval(Math.max(15, mins * 60));
  }
}

async function injectScriptsIntoTab(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['spa-hook.js'],
      world: 'MAIN'
    });
  } catch {}
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content.js']
    });
  } catch {}
}

function buildLockPayloadForUrl(state, url) {
  if (!state || !state.initialized || !url) return null;
  const rule = findMatchingRule(url, state.rules);
  if (!rule || !isRuleLocked(rule, Date.now(), state.sessionNonce)) return null;
  return {
    theme: state.theme,
    security: state.security,
    rule: {
      id: rule.id,
      label: rule.label,
      pattern: rule.pattern,
      scope: rule.scope,
      pinMode: rule.pinMode,
      hint: rule.hint || '',
      lockedOutUntil: rule.lockedOutUntil || null
    }
  };
}

async function updateTabActionIcon(tabId, url, state) {
  if (!tabId || !chrome.action?.setIcon) return;
  const matchedRule = state?.initialized && url ? findMatchingRule(url, state.rules) : null;
  const isProtected = Boolean(matchedRule);
  const isLocked = isProtected ? isRuleLocked(matchedRule, Date.now(), state.sessionNonce) : false;
  const iconSet = isProtected
    ? {
        16: 'icons/protected16.png',
        48: 'icons/protected48.png',
        128: 'icons/protected128.png'
      }
    : {
        16: 'icons/icon16.png',
        48: 'icons/icon48.png',
        128: 'icons/icon128.png'
      };
  const title = isProtected
    ? (isLocked ? 'CloudFire — Protected (Locked)' : 'CloudFire — Protected')
    : 'CloudFire — Not protected';
  chrome.action.setIcon({ tabId, path: iconSet }).catch(() => {});
  chrome.action.setTitle({ tabId, title }).catch(() => {});
}

async function ensureTabEvaluated(tabId, url) {
  if (!tabId) return;
  const { state } = await getStateAndSecrets();
  await updateTabActionIcon(tabId, url || '', state);
  if (url && !isInjectableUrl(url)) return;
  const forcePayload = url ? buildLockPayloadForUrl(state, url) : null;
  const msg = forcePayload
    ? { type: 'CF_FORCE_LOCK', url, payload: forcePayload }
    : { type: 'CF_REEVALUATE', url };
  try {
    await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    await injectScriptsIntoTab(tabId);
    chrome.tabs.sendMessage(tabId, msg).catch(() => {});
  }
}

async function notifyAllTabsEvaluate() {
  const tabs = await chrome.tabs.query({});
  const { state } = await getStateAndSecrets();
  for (const tab of tabs) {
    if (!tab.id) continue;
    if (!isInjectableUrl(tab.url)) {
      updateTabActionIcon(tab.id, tab.url || '', state);
      continue;
    }
    ensureTabEvaluated(tab.id, tab.url);
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const { state } = await getStateAndSecrets();
  await configureIdleDetection(state);
  await syncDynamicPrehide(state);
  await notifyAllTabsEvaluate();
  if (details.reason === 'install' || !state.initialized) {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') });
  }
});

chrome.runtime.onStartup.addListener(async () => {
  const { state } = await getStateAndSecrets();
  state.rules = state.rules.map((r) => ({
    ...r,
    unlockedUntil: null,
    unlockedSessionNonce: null,
    failedAttempts: 0,
    lockedOutUntil: null
  }));
  await saveState(state);
  await configureIdleDetection(state);
  await notifyAllTabsEvaluate();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.cloudfireState?.newValue) {
    syncDynamicPrehide(changes.cloudfireState.newValue);
  }
});

async function lockAllRules(reasonDetail) {
  const { state } = await getStateAndSecrets();
  let changed = false;
  state.rules = state.rules.map((r) => {
    if (r.unlockedUntil !== null) {
      changed = true;
      return { ...r, unlockedUntil: null, unlockedSessionNonce: null };
    }
    return r;
  });
  if (changed) {
    pushAudit(state, 'locked', 'All rules', reasonDetail);
    await saveState(state);
    await notifyAllTabsEvaluate();
  }
}

chrome.idle.onStateChanged.addListener(async (newState) => {
  const { state } = await getStateAndSecrets();
  const mins = Number(state.security?.idleLockMinutes || 0);
  if (mins > 0 && (newState === 'idle' || newState === 'locked')) {
    await lockAllRules('Idle auto-lock (' + newState + ')');
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'lock-all-now') {
    await lockAllRules('Keyboard shortcut (Alt+Shift+L)');
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith('cf-relock:')) return;
  const ruleId = alarm.name.slice('cf-relock:'.length);
  const { state } = await getStateAndSecrets();
  let changed = false;
  state.rules = state.rules.map((r) => {
    if (r.id === ruleId) {
      changed = true;
      pushAudit(state, 'locked', r.label, 'Auto-relock timer expired');
      return { ...r, unlockedUntil: null, unlockedSessionNonce: null };
    }
    return r;
  });
  if (changed) {
    await saveState(state);
    await notifyAllTabsEvaluate();
  }
});

function handleNavigationEvent(details) {
  if (details.tabId < 0) return;
  ensureTabEvaluated(details.tabId, details.url);
}

chrome.webNavigation.onCommitted.addListener(handleNavigationEvent);
chrome.webNavigation.onHistoryStateUpdated.addListener(handleNavigationEvent);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(handleNavigationEvent);

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    const liveUrl = changeInfo.url || tab?.url || '';
    if (isInjectableUrl(liveUrl)) {
      ensureTabEvaluated(tabId, liveUrl);
    } else {
      const { state } = await getStateAndSecrets();
      updateTabActionIcon(tabId, liveUrl, state);
    }
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    if (tab && isInjectableUrl(tab.url)) {
      ensureTabEvaluated(tab.id, tab.url);
    } else if (tab) {
      const { state } = await getStateAndSecrets();
      updateTabActionIcon(tab.id, tab.url || '', state);
    }
  } catch {}
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const { state, secrets, sessionNonce } = await getStateAndSecrets();

    if (msg.type === 'CF_VERIFY_PIN') {
      const rule = state.rules.find((r) => r.id === msg.ruleId);
      if (!rule) {
        sendResponse({ ok: false, error: 'Rule not found.' });
        return;
      }

      const now = Date.now();
      if (rule.lockedOutUntil && now < rule.lockedOutUntil) {
        const waitSec = Math.ceil((rule.lockedOutUntil - now) / 1000);
        sendResponse({
          ok: false,
          lockedOutUntil: rule.lockedOutUntil,
          error: 'Try again in ' + waitSec + 's.'
        });
        return;
      }

      const enteredHash = await sha256Hex(msg.pin || '');
      const customHash = secrets.customPinHashes?.[rule.id];
      const expectedHash = rule.pinMode === 'custom' && customHash ? customHash : secrets.globalPinHash;

      if (!expectedHash || enteredHash !== expectedHash) {
        const maxAttempts = state.security?.maxAttempts ?? 5;
        const lockoutSec = state.security?.lockoutSeconds ?? 30;
        const nextAttempts = (rule.failedAttempts || 0) + 1;

        if (maxAttempts > 0 && nextAttempts >= maxAttempts) {
          rule.failedAttempts = 0;
          rule.lockedOutUntil = now + lockoutSec * 1000;
          pushAudit(state, 'lockout', rule.label, 'Cooldown activated (' + lockoutSec + 's)');
          await saveState(state);
          sendResponse({
            ok: false,
            lockedOutUntil: rule.lockedOutUntil,
            error: 'Locked for ' + lockoutSec + 's.'
          });
          return;
        }

        rule.failedAttempts = nextAttempts;
        pushAudit(state, 'failed', rule.label, 'Incorrect PIN');
        await saveState(state);
        const remaining = maxAttempts > 0 ? ' (' + (maxAttempts - nextAttempts) + ' left)' : '';
        sendResponse({ ok: false, error: 'Incorrect passcode.' + remaining });
        return;
      }

      rule.failedAttempts = 0;
      rule.lockedOutUntil = null;
      rule.lastUnlockedAt = now;

      if (msg.expireProtection && state.security?.allowExpireFromLockScreen) {
        rule.expired = true;
        rule.enabled = false;
        rule.unlockedUntil = null;
        rule.unlockedSessionNonce = null;
        pushAudit(state, 'expired', rule.label, 'Protection disabled');
        await chrome.alarms.clear('cf-relock:' + rule.id);
        await saveState(state);
        await notifyAllTabsEvaluate();
        sendResponse({ ok: true, expired: true });
        return;
      }

      const relockMs = relockToMs(rule.relock);
      rule.unlockedUntil = relockMs === null ? -1 : now + relockMs;
      rule.unlockedSessionNonce = relockMs === null ? sessionNonce : null;
      pushAudit(state, 'unlock', rule.label, 'Unlocked (' + formatRelockLabel(rule.relock) + ')');
      await saveState(state);

      await chrome.alarms.clear('cf-relock:' + rule.id);
      if (relockMs !== null) {
        const delayInMinutes = Math.max(relockMs / 60000, 0.05);
        chrome.alarms.create('cf-relock:' + rule.id, { delayInMinutes });
        if (relockMs < 60000) {
          setTimeout(async () => {
            const latest = await getStateAndSecrets();
            const target = latest.state.rules.find((r) => r.id === rule.id);
            if (target && target.unlockedUntil && target.unlockedUntil !== -1 && Date.now() >= target.unlockedUntil) {
              target.unlockedUntil = null;
              target.unlockedSessionNonce = null;
              pushAudit(latest.state, 'locked', target.label, 'Relock timer expired');
              await saveState(latest.state);
              await notifyAllTabsEvaluate();
            }
          }, relockMs + 150);
        }
      }

      await notifyAllTabsEvaluate();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'CF_SAFE_LEAVE_TAB') {
      const tabId = sender?.tab?.id;
      if (tabId) {
        chrome.tabs.update(tabId, { url: 'chrome://newtab/' }).catch(() => {
          chrome.tabs.update(tabId, { url: 'about:blank' }).catch(() => {});
        });
      }
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'CF_NOTIFY_EVALUATE') {
      await configureIdleDetection(state);
      await syncDynamicPrehide(state);
      await notifyAllTabsEvaluate();
      sendResponse({ ok: true });
      return;
    }

    sendResponse({ ok: false });
  })();
  return true;
});
