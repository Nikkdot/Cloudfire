(() => {
  if (window.__cfContentLoaded) return;
  window.__cfContentLoaded = true;

  const HOST_ID = 'cloudfire-lock-shield-host';
  const HIDE_STYLE_ID = 'cloudfire-hide-style';
  const FAVICON_ID = 'cloudfire-locked-favicon';
  const MASKED_TITLE = 'Locked';
  const isTopFrame = window === window.top;

  let cachedState = null;
  let lastCheckedUrl = location.href;
  let activeRuleId = null;
  let activePayload = null;
  let activeInput = null;
  let pinBuffer = '';
  let isUnlocking = false;
  let savedTitle = null;
  let savedIconClones = null;
  let lockoutInterval = null;
  let shieldObserver = null;

  function isLocalFileUrl(raw) {
    const trimmed = (raw || '').trim();
    return (
      trimmed.toLowerCase().startsWith('file://') ||
      trimmed.startsWith('/') ||
      /^[a-zA-Z]:[\\/]/.test(trimmed)
    );
  }

  function normalizeFilePath(raw) {
    let cleaned = (raw || '').trim();
    if (/^[a-zA-Z]:[\\/]/.test(cleaned)) {
      cleaned = 'file:///' + cleaned.replace(/\\/g, '/');
    } else if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
      cleaned = 'file://' + cleaned;
    } else if (!cleaned.toLowerCase().startsWith('file://')) {
      cleaned = 'file:///' + cleaned.replace(/\\/g, '/');
    }
    try {
      return decodeURI(cleaned).replace(/\\/g, '/');
    } catch {
      return cleaned.replace(/\\/g, '/');
    }
  }

  function parseUrlSafe(raw) {
    const trimmed = (raw || '').trim();
    if (!trimmed) return null;
    if (isLocalFileUrl(trimmed)) {
      try {
        return new URL(normalizeFilePath(trimmed));
      } catch {
        return null;
      }
    }
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed;
    try {
      return new URL(withScheme);
    } catch {
      return null;
    }
  }

  function safeDecodeUri(raw) {
    try {
      return decodeURI(raw);
    } catch {
      return raw;
    }
  }

  function normalizePattern(rawInput, scope) {
    const trimmed = (rawInput || '').trim();
    if (!trimmed) return '';
    if (scope === 'file' || isLocalFileUrl(trimmed)) {
      return normalizeFilePath(trimmed);
    }
    const parsed = parseUrlSafe(trimmed);
    if (!parsed) return trimmed.toLowerCase();
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (scope === 'domain') return host;
    const pathname = parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/, '');
    return safeDecodeUri(host + pathname + parsed.search + parsed.hash);
  }

  function doesRuleMatchUrl(rule, targetUrl) {
    if (!rule || !rule.enabled || rule.expired) return false;
    const trimmed = (targetUrl || '').trim();
    if (!trimmed) return false;

    if (rule.scope === 'file') {
      if (!isLocalFileUrl(trimmed)) return false;
      const normTarget = normalizeFilePath(trimmed);
      const normPattern = normalizeFilePath(rule.pattern);
      if (normPattern.endsWith('/')) {
        return normTarget.startsWith(normPattern) || normTarget + '/' === normPattern;
      }
      return normTarget === normPattern;
    }

    if (isLocalFileUrl(trimmed)) return false;
    const parsedTarget = parseUrlSafe(trimmed);
    if (!parsedTarget) return false;

    if (rule.scope === 'domain') {
      const targetHost = parsedTarget.hostname.toLowerCase().replace(/^www\./, '');
      const patternHost = rule.pattern.toLowerCase().replace(/^www\./, '');
      return targetHost === patternHost || targetHost.endsWith('.' + patternHost);
    }

    const parsedRule = parseUrlSafe(rule.pattern);
    if (!parsedRule) {
      return normalizePattern(trimmed, 'exact') === normalizePattern(rule.pattern, 'exact');
    }

    const targetHost = parsedTarget.hostname.toLowerCase().replace(/^www\./, '');
    const ruleHost = parsedRule.hostname.toLowerCase().replace(/^www\./, '');
    if (targetHost !== ruleHost) return false;

    const targetPath = parsedTarget.pathname === '/' ? '/' : parsedTarget.pathname.replace(/\/+$/, '');
    const rulePath = parsedRule.pathname === '/' ? '/' : parsedRule.pathname.replace(/\/+$/, '');
    if (safeDecodeUri(targetPath) !== safeDecodeUri(rulePath)) return false;

    if (parsedRule.search && safeDecodeUri(parsedTarget.search) !== safeDecodeUri(parsedRule.search)) {
      return false;
    }
    if (parsedRule.hash && safeDecodeUri(parsedTarget.hash) !== safeDecodeUri(parsedRule.hash)) {
      return false;
    }
    return true;
  }

  function findMatchingRule(targetUrl, rules) {
    const matches = (rules || []).filter((r) => doesRuleMatchUrl(r, targetUrl));
    if (matches.length === 0) return null;
    const order = { exact: 0, file: 1, domain: 2 };
    matches.sort((a, b) => (order[a.scope] ?? 9) - (order[b.scope] ?? 9));
    return matches[0];
  }

  function isRuleLocked(rule, now = Date.now(), sessionNonce = null) {
    if (!rule || !rule.enabled || rule.expired) return false;
    if (rule.unlockedUntil === null || rule.unlockedUntil === undefined) return true;
    if (rule.unlockedUntil === -1) {
      if (sessionNonce && rule.unlockedSessionNonce && rule.unlockedSessionNonce !== sessionNonce) {
        return true;
      }
      return false;
    }
    return now >= rule.unlockedUntil;
  }

  function hideDocument(theme) {
    const root = document.documentElement;
    if (!root) return;
    root.removeAttribute('data-cf-open');
    const bg = theme === 'light' ? '#f7f8fa' : '#090b0e';
    let hideStyle = document.getElementById(HIDE_STYLE_ID);
    if (!hideStyle) {
      hideStyle = document.createElement('style');
      hideStyle.id = HIDE_STYLE_ID;
      hideStyle.textContent = `
        html { overflow: hidden !important; background: ${bg} !important; }
        html::before {
          content: "" !important;
          position: fixed !important;
          inset: 0 !important;
          width: 100vw !important;
          height: 100vh !important;
          z-index: 2147483646 !important;
          background: ${bg} !important;
          pointer-events: auto !important;
        }
        html > *:not(#${HOST_ID}):not(#${HIDE_STYLE_ID}) {
          display: none !important;
          opacity: 0 !important;
          visibility: hidden !important;
          transition: none !important;
          animation: none !important;
          pointer-events: none !important;
        }
      `;
      root.appendChild(hideStyle);
    } else if (root.lastElementChild !== hideStyle && !document.getElementById(HOST_ID)) {
      root.appendChild(hideStyle);
    }
    if (document.body && !document.body.inert) {
      document.body.inert = true;
    }
  }

  function revealDocument() {
    if (document.documentElement) {
      document.documentElement.setAttribute('data-cf-open', '1');
    }
    const hideStyle = document.getElementById(HIDE_STYLE_ID);
    if (hideStyle) hideStyle.remove();
    if (document.body) {
      document.body.inert = false;
    }
  }

  function pauseBackgroundMedia() {
    try {
      document.querySelectorAll('video, audio').forEach((el) => {
        if (!el.paused) el.pause();
      });
    } catch {}
  }

  function restoreTitle() {
    if (isTopFrame && savedTitle !== null) {
      document.title = savedTitle;
      savedTitle = null;
    }
  }

  function applyLockedFavicon() {
    if (!isTopFrame) return;
    const targetHref = chrome.runtime.getURL('icons/icon48.png');
    const targetParent = document.head || document.documentElement;
    if (!targetParent) return;

    const existingIcons = Array.from(document.querySelectorAll('link[rel*="icon"]'));
    for (const icon of existingIcons) {
      if (icon.id === FAVICON_ID) continue;
      if (!savedIconClones) savedIconClones = [];
      if (!icon.href || !icon.href.startsWith('chrome-extension://')) {
        savedIconClones.push(icon.cloneNode(true));
      }
      icon.remove();
    }
    if (!savedIconClones) savedIconClones = [];

    let cfIcon = document.getElementById(FAVICON_ID);
    if (!cfIcon) {
      cfIcon = document.createElement('link');
      cfIcon.id = FAVICON_ID;
      cfIcon.rel = 'icon';
      cfIcon.type = 'image/png';
      cfIcon.href = targetHref;
      targetParent.appendChild(cfIcon);
    } else {
      if (cfIcon.href !== targetHref) cfIcon.href = targetHref;
      if (document.head && cfIcon.parentNode !== document.head) {
        document.head.appendChild(cfIcon);
      }
    }
  }

  function restoreFavicon() {
    if (!isTopFrame) return;
    const cfIcon = document.getElementById(FAVICON_ID);
    if (cfIcon) cfIcon.remove();
    if (savedIconClones && savedIconClones.length > 0) {
      const targetParent = document.head || document.documentElement;
      if (targetParent) {
        for (const clone of savedIconClones) {
          targetParent.appendChild(clone);
        }
      }
    }
    savedIconClones = null;
  }

  function stopObserver() {
    if (shieldObserver) {
      shieldObserver.disconnect();
      shieldObserver = null;
    }
  }

  function removeShield() {
    stopObserver();
    if (lockoutInterval) {
      clearInterval(lockoutInterval);
      lockoutInterval = null;
    }
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();
    activeRuleId = null;
    activePayload = null;
    activeInput = null;
    pinBuffer = '';
    isUnlocking = false;
    restoreTitle();
    restoreFavicon();
    revealDocument();
  }

  function startTamperGuard(host, maskTitle, theme) {
    stopObserver();
    const root = document.documentElement || document;
    shieldObserver = new MutationObserver(() => {
      if (!activeRuleId || isUnlocking) return;
      hideDocument(theme);
      applyLockedFavicon();
      const rootEl = document.documentElement;
      if (rootEl && !document.getElementById(HOST_ID)) {
        rootEl.appendChild(host);
      }
      if (host.style.display === 'none' || host.style.visibility === 'hidden' || host.style.opacity === '0') {
        host.style.cssText = 'position:fixed !important;inset:0 !important;z-index:2147483647 !important;display:block !important;visibility:visible !important;opacity:1 !important;pointer-events:auto !important;';
      }
      if (isTopFrame && maskTitle && document.title !== MASKED_TITLE) {
        if (savedTitle === null) savedTitle = document.title;
        document.title = MASKED_TITLE;
      }
    });
    shieldObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'inert', 'data-cf-open']
    });
  }

  window.addEventListener('focusin', (e) => {
    if (!activeRuleId || isUnlocking) return;
    const host = document.getElementById(HOST_ID);
    if (!host) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (!path.includes(host) && activeInput) {
      e.stopImmediatePropagation();
      activeInput.focus({ preventScroll: true });
    }
  }, true);

  document.addEventListener('play', (e) => {
    if (activeRuleId && !isUnlocking && e.target && typeof e.target.pause === 'function') {
      e.target.pause();
    }
  }, true);

  function getOriginalFaviconUrl() {
    if (location.protocol === 'file:') return null;
    if (savedIconClones && savedIconClones.length > 0) {
      for (const clone of savedIconClones) {
        const href = clone.getAttribute('href') || clone.href;
        if (href && !href.startsWith('chrome-extension://')) {
          try {
            return new URL(href, location.href).href;
          } catch {
            return href;
          }
        }
      }
    }
    const links = Array.from(document.querySelectorAll('link[rel*="icon"]'));
    for (const link of links) {
      if (link.id === FAVICON_ID) continue;
      if (link.href && !link.href.startsWith('chrome-extension://')) {
        return link.href;
      }
    }
    return location.origin + '/favicon.ico';
  }

  function getSiteInitials() {
    if (location.protocol === 'file:') return 'FILE';
    const host = location.hostname.replace(/^www\./, '');
    return (host.slice(0, 2) || 'WB').toUpperCase();
  }

  function sendVerifyPin(payload, attempt = 0) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(payload, (res) => {
        if (chrome.runtime.lastError && attempt === 0) {
          setTimeout(() => {
            sendVerifyPin(payload, 1).then(resolve);
          }, 90);
          return;
        }
        resolve(res || null);
      });
    });
  }

  function renderShield(payload) {
    const { rule, theme, security } = payload;
    const existingHost = document.getElementById(HOST_ID);
    if (existingHost && activeRuleId === rule.id && activePayload?.url === location.href) {
      hideDocument(theme);
      return;
    }

    stopObserver();
    if (lockoutInterval) {
      clearInterval(lockoutInterval);
      lockoutInterval = null;
    }
    if (existingHost) existingHost.remove();
    restoreTitle();

    activeRuleId = rule.id;
    activePayload = { ...payload, url: location.href };
    pinBuffer = '';
    isUnlocking = false;

    const faviconUrl = getOriginalFaviconUrl();

    hideDocument(theme);
    pauseBackgroundMedia();
    applyLockedFavicon();

    const maskTitle = Boolean(security?.maskTabTitle);
    if (isTopFrame && maskTitle) {
      savedTitle = document.title;
      document.title = MASKED_TITLE;
    }

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed !important;inset:0 !important;z-index:2147483647 !important;display:block !important;visibility:visible !important;opacity:1 !important;pointer-events:auto !important;';
    host.addEventListener('keydown', (e) => e.stopPropagation());
    host.addEventListener('keypress', (e) => e.stopPropagation());
    host.addEventListener('keyup', (e) => e.stopPropagation());
    host.addEventListener('beforeinput', (e) => e.stopPropagation());
    host.addEventListener('input', (e) => e.stopPropagation());

    const shadow = host.attachShadow({ mode: 'closed' });

    const isDark = theme !== 'light';
    const protectedIconUrl = chrome.runtime.getURL('icons/protected128.png');
    const defaultIconUrl = chrome.runtime.getURL('icons/icon128.png');

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .cf-backdrop {
        position: fixed; inset: 0;
        background: ${isDark ? '#090b0e' : '#f7f8fa'};
        color: ${isDark ? '#f4f6fa' : '#0f172a'};
        display: flex; align-items: center; justify-content: center;
        padding: 20px; overflow-y: auto;
      }
      .cf-card {
        width: 100%; max-width: 356px;
        background: ${isDark ? '#11141b' : '#ffffff'};
        border: 1px solid ${isDark ? '#1e2430' : '#e5e7eb'};
        border-radius: 16px;
        padding: 28px 24px 18px;
        box-shadow: 0 18px 40px rgba(0, 0, 0, ${isDark ? '0.5' : '0.08'});
        text-align: center;
      }
      .cf-bridge {
        display: flex; align-items: center; justify-content: center; gap: 12px;
        margin-bottom: 20px;
      }
      .cf-app-icon, .cf-site-icon {
        width: 48px; height: 48px; border-radius: 12px;
        background: ${isDark ? '#161b24' : '#f8fafc'};
        border: 1px solid ${isDark ? '#242b38' : '#e2e8f0'};
        display: flex; align-items: center; justify-content: center;
        overflow: hidden; flex-shrink: 0;
      }
      .cf-site-icon {
        font-weight: 600; font-size: 13px;
        color: ${isDark ? '#cbd5e1' : '#334155'};
      }
      .cf-app-icon img { width: 42px; height: 42px; object-fit: contain; transform: scale(1.12); }
      .cf-site-icon img { width: 24px; height: 24px; object-fit: contain; }
      .cf-connector { width: 16px; height: 1px; background: ${isDark ? '#242b38' : '#e2e8f0'}; }
      .cf-lock-badge {
        width: 38px; height: 38px; border-radius: 999px;
        background: ${isDark ? 'rgba(37, 99, 235, 0.14)' : '#eff6ff'};
        border: 1px solid ${isDark ? 'rgba(59, 130, 246, 0.35)' : '#bfdbfe'};
        display: flex; align-items: center; justify-content: center;
        color: ${isDark ? '#60a5fa' : '#2563eb'};
        transition: transform 0.32s cubic-bezier(0.16, 1, 0.3, 1), background-color 0.25s, color 0.25s, border-color 0.25s;
      }
      .cf-lock-badge.unlocked {
        background: ${isDark ? 'rgba(16, 185, 129, 0.16)' : '#ecfdf5'};
        border-color: ${isDark ? 'rgba(16, 185, 129, 0.4)' : '#a7f3d0'};
        color: #10b981;
        transform: scale(1.08);
      }
      .cf-lock-badge.has-error {
        background: ${isDark ? 'rgba(220, 38, 38, 0.16)' : '#fef2f2'};
        border-color: ${isDark ? 'rgba(239, 68, 68, 0.45)' : '#fecaca'};
        color: #ef4444;
      }
      .cf-lock-shackle {
        transition: transform 0.35s cubic-bezier(0.16, 1, 0.3, 1);
        transform-origin: 17px 11px;
      }
      .cf-lock-badge.unlocked .cf-lock-shackle { transform: translateY(-3px) rotate(18deg); }
      h1 { margin: 0 0 10px; font-size: 16px; font-weight: 600; letter-spacing: -0.015em; }
      .cf-url {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        color: ${isDark ? '#94a3b8' : '#64748b'};
        background: ${isDark ? '#0c0f14' : '#f1f5f9'};
        border: 1px solid ${isDark ? '#1e2430' : '#e2e8f0'};
        border-radius: 9px; padding: 7px 10px;
        word-break: break-all; margin-bottom: 14px;
      }
      .cf-hint { font-size: 11px; color: ${isDark ? '#94a3b8' : '#64748b'}; margin-bottom: 10px; }
      .cf-input-row { position: relative; margin-bottom: 8px; }
      .cf-input {
        width: 100%; height: 44px; border-radius: 10px;
        border: 1px solid ${isDark ? '#242b38' : '#cbd5e1'};
        background: ${isDark ? '#090b0e' : '#ffffff'};
        color: ${isDark ? '#f8fafc' : '#0f172a'};
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 17px; letter-spacing: 0.22em;
        text-align: center; outline: none; padding: 0 42px;
      }
      .cf-input::placeholder {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        letter-spacing: normal;
        color: ${isDark ? '#64748b' : '#94a3b8'};
      }
      .cf-input:focus { border-color: #2563eb; }
      .cf-eye {
        position: absolute; right: 8px; top: 50%; transform: translateY(-50%);
        background: none; border: none; cursor: pointer;
        color: ${isDark ? '#64748b' : '#94a3b8'};
        width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center;
      }
      .cf-eye:hover { color: ${isDark ? '#cbd5e1' : '#334155'}; }
      .cf-error { min-height: 16px; font-size: 11px; font-weight: 500; color: #f59e0b; margin-bottom: 8px; }
      .cf-keypad-toggle {
        background: none; border: none;
        color: ${isDark ? '#94a3b8' : '#64748b'};
        padding: 4px 8px; font-size: 12px; font-weight: 500;
        cursor: pointer; margin-bottom: 10px;
      }
      .cf-keypad-toggle:hover { color: ${isDark ? '#f8fafc' : '#0f172a'}; }
      .cf-keypad {
        display: none; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 12px;
      }
      .cf-keypad.open { display: grid; }
      .cf-key {
        height: 40px; border-radius: 9px;
        border: 1px solid ${isDark ? '#1e2430' : '#e2e8f0'};
        background: ${isDark ? '#161b24' : '#f8fafc'};
        color: ${isDark ? '#f4f6fa' : '#0f172a'};
        font-size: 15px; font-weight: 500; cursor: pointer;
        transition: transform 0.1s, background-color 0.12s;
      }
      .cf-key:hover { background: ${isDark ? '#1e2430' : '#f1f5f9'}; }
      .cf-key:active { transform: scale(0.96); }
      .cf-key.muted { font-size: 11px; color: ${isDark ? '#94a3b8' : '#64748b'}; }
      .cf-expire-row {
        display: flex; align-items: center; justify-content: center; gap: 8px;
        font-size: 11px; color: ${isDark ? '#94a3b8' : '#64748b'};
        margin-bottom: 12px; cursor: pointer;
      }
      .cf-submit {
        width: 100%; height: 42px; border-radius: 10px; border: none;
        background: #2563eb; color: #ffffff;
        font-size: 13px; font-weight: 600; cursor: pointer;
      }
      .cf-submit:hover { background: #1d4ed8; }
      .cf-footer {
        margin-top: 14px; padding-top: 12px;
        border-top: 1px solid ${isDark ? '#1e2430' : '#e5e7eb'};
        display: flex; align-items: center; justify-content: flex-start;
      }
      .cf-back-btn {
        background: none; border: none; padding: 4px 2px;
        display: inline-flex; align-items: center; gap: 6px;
        font-size: 12px; font-weight: 500; cursor: pointer;
        color: ${isDark ? '#94a3b8' : '#64748b'};
      }
      .cf-back-btn:hover { color: ${isDark ? '#f8fafc' : '#0f172a'}; }
    `;

    const eyeShowSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
    const eyeHideSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>';

    const expireHtml = security?.allowExpireFromLockScreen
      ? `<label class="cf-expire-row"><input type="checkbox" id="cfExpireCheck" /><span>Disable lock for this site</span></label>`
      : '';

    const footerHtml = isTopFrame
      ? `<div class="cf-footer">
          <button type="button" class="cf-back-btn" id="cfBackBtn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="m12 19-7-7 7-7"></path>
              <path d="M19 12H5"></path>
            </svg>
            <span>Back</span>
          </button>
        </div>`
      : '';

    const wrapper = document.createElement('div');
    wrapper.className = 'cf-backdrop';
    wrapper.innerHTML = `
      <div class="cf-card">
        <div class="cf-bridge">
          <div class="cf-app-icon" title="CloudFire"><img id="cfAppImg" src="${protectedIconUrl}" alt="CloudFire" /></div>
          <div class="cf-connector"></div>
          <div class="cf-lock-badge" id="cfLockBadge" aria-label="Locked">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
              <path class="cf-lock-shackle" d="M7 11V7a5 5 0 0 1 10 0v4"></path>
            </svg>
          </div>
          <div class="cf-connector"></div>
          <div class="cf-site-icon" id="cfSiteIcon"></div>
        </div>
        <h1>Enter passcode</h1>
        <div class="cf-url" id="cfUrlBox"></div>
        <div class="cf-hint" id="cfHintBox" style="display:none;"></div>
        <form id="cfForm">
          <div class="cf-input-row">
            <input id="cfPinInput" class="cf-input" type="password" inputmode="numeric" autocomplete="off" placeholder="Passcode" autofocus />
            <button type="button" class="cf-eye" id="cfEyeBtn" aria-label="Show passcode">${eyeShowSvg}</button>
          </div>
          <div class="cf-error" id="cfError"></div>
          <button type="button" class="cf-keypad-toggle" id="cfKeypadToggle">Digital keyboard</button>
          <div class="cf-keypad" id="cfKeypad">
            <button type="button" class="cf-key" data-digit="1">1</button>
            <button type="button" class="cf-key" data-digit="2">2</button>
            <button type="button" class="cf-key" data-digit="3">3</button>
            <button type="button" class="cf-key" data-digit="4">4</button>
            <button type="button" class="cf-key" data-digit="5">5</button>
            <button type="button" class="cf-key" data-digit="6">6</button>
            <button type="button" class="cf-key" data-digit="7">7</button>
            <button type="button" class="cf-key" data-digit="8">8</button>
            <button type="button" class="cf-key" data-digit="9">9</button>
            <button type="button" class="cf-key muted" data-action="clear">Clear</button>
            <button type="button" class="cf-key" data-digit="0">0</button>
            <button type="button" class="cf-key muted" data-action="back">Del</button>
          </div>
          ${expireHtml}
          <button type="submit" class="cf-submit" id="cfSubmitBtn">Unlock</button>
        </form>
        ${footerHtml}
      </div>
    `;

    shadow.appendChild(style);
    shadow.appendChild(wrapper);

    shadow.getElementById('cfUrlBox').textContent = location.href;
    if (rule.hint) {
      const hintBox = shadow.getElementById('cfHintBox');
      hintBox.style.display = 'block';
      hintBox.textContent = 'Hint: ' + rule.hint;
    }

    const siteIconEl = shadow.getElementById('cfSiteIcon');
    if (faviconUrl) {
      const img = document.createElement('img');
      img.src = faviconUrl;
      img.alt = '';
      img.onerror = () => { siteIconEl.textContent = getSiteInitials(); };
      siteIconEl.appendChild(img);
    } else {
      siteIconEl.textContent = getSiteInitials();
    }

    const input = shadow.getElementById('cfPinInput');
    activeInput = input;
    const errorEl = shadow.getElementById('cfError');
    const badge = shadow.getElementById('cfLockBadge');
    const appImg = shadow.getElementById('cfAppImg');
    const eyeBtn = shadow.getElementById('cfEyeBtn');
    const form = shadow.getElementById('cfForm');
    const keypad = shadow.getElementById('cfKeypad');
    const keypadToggle = shadow.getElementById('cfKeypadToggle');
    const expireCheck = shadow.getElementById('cfExpireCheck');
    const backBtn = shadow.getElementById('cfBackBtn');

    function startLockoutCountdown(untilMs) {
      if (lockoutInterval) clearInterval(lockoutInterval);
      badge.classList.add('has-error');
      const update = () => {
        const left = Math.ceil((untilMs - Date.now()) / 1000);
        if (left <= 0) {
          clearInterval(lockoutInterval);
          lockoutInterval = null;
          errorEl.textContent = '';
          badge.classList.remove('has-error');
          input.disabled = false;
          input.focus({ preventScroll: true });
        } else {
          input.disabled = true;
          errorEl.textContent = 'Try again in ' + left + 's.';
        }
      };
      update();
      lockoutInterval = setInterval(update, 500);
    }

    if (rule.lockedOutUntil && Date.now() < rule.lockedOutUntil) {
      startLockoutCountdown(rule.lockedOutUntil);
    }

    keypadToggle.addEventListener('click', () => {
      const isOpen = keypad.classList.toggle('open');
      keypadToggle.textContent = isOpen ? 'Hide keyboard' : 'Digital keyboard';
      input.focus({ preventScroll: true });
    });

    eyeBtn.addEventListener('click', () => {
      const nextType = input.type === 'password' ? 'text' : 'password';
      input.type = nextType;
      eyeBtn.innerHTML = nextType === 'password' ? eyeShowSvg : eyeHideSvg;
      input.focus({ preventScroll: true });
    });

    input.addEventListener('input', () => {
      pinBuffer = input.value;
      errorEl.textContent = '';
      badge.classList.remove('has-error');
    });

    keypad.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || isUnlocking) return;
      const digit = btn.dataset.digit;
      const action = btn.dataset.action;
      if (digit !== undefined) pinBuffer += digit;
      else if (action === 'clear') pinBuffer = '';
      else if (action === 'back') pinBuffer = pinBuffer.slice(0, -1);
      input.value = pinBuffer;
      errorEl.textContent = '';
      badge.classList.remove('has-error');
      input.focus({ preventScroll: true });
    });

    if (backBtn) {
      backBtn.addEventListener('click', () => {
        if (isUnlocking) return;
        const beforeUrl = location.href;
        backBtn.disabled = true;
        if (window.history.length > 1) {
          window.history.back();
          setTimeout(() => {
            if (activeRuleId && !isUnlocking && location.href === beforeUrl) {
              chrome.runtime.sendMessage({ type: 'CF_SAFE_LEAVE_TAB' });
            } else {
              backBtn.disabled = false;
            }
          }, 260);
        } else {
          chrome.runtime.sendMessage({ type: 'CF_SAFE_LEAVE_TAB' });
        }
      });
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isUnlocking) return;
      const val = input.value;
      if (!val) {
        errorEl.textContent = 'Enter your passcode.';
        badge.classList.add('has-error');
        input.focus({ preventScroll: true });
        return;
      }
      const expireProtection = Boolean(expireCheck && expireCheck.checked);
      const res = await sendVerifyPin({
        type: 'CF_VERIFY_PIN',
        ruleId: rule.id,
        pin: val,
        expireProtection
      });
      if (res && res.ok) {
        const unlockedRuleId = rule.id;
        isUnlocking = true;
        errorEl.textContent = '';
        badge.classList.remove('has-error');
        badge.classList.add('unlocked');
        if (appImg) appImg.src = defaultIconUrl;
        setTimeout(() => {
          if (activeRuleId === unlockedRuleId) {
            removeShield();
          } else {
            isUnlocking = false;
          }
        }, 420);
      } else {
        badge.classList.add('has-error');
        if (res && res.lockedOutUntil) {
          startLockoutCountdown(res.lockedOutUntil);
        } else {
          errorEl.textContent = (res && res.error) || 'Incorrect passcode.';
          input.select();
        }
      }
    });

    const mountTarget = document.documentElement || document.body;
    if (mountTarget) {
      mountTarget.appendChild(host);
      startTamperGuard(host, maskTitle, theme);
      setTimeout(() => input.focus({ preventScroll: true }), 40);
    }
  }

  function applyStateEvaluation(state, targetUrl) {
    if (!state || !state.initialized) {
      if (activeRuleId && !isUnlocking) removeShield();
      else revealDocument();
      restoreFavicon();
      return;
    }
    const rule = findMatchingRule(targetUrl, state.rules);
    if (!rule || !isRuleLocked(rule, Date.now(), state.sessionNonce)) {
      if (activeRuleId && !isUnlocking) removeShield();
      else {
        revealDocument();
        restoreFavicon();
      }
      return;
    }
    renderShield({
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
    });
  }

  function evaluateCurrentUrl() {
    const liveUrl = location.href;
    lastCheckedUrl = liveUrl;

    if (cachedState) {
      applyStateEvaluation(cachedState, liveUrl);
    }

    chrome.storage.local.get(['cloudfireState'], (data) => {
      cachedState = data?.cloudfireState || null;
      applyStateEvaluation(cachedState, location.href);
      ensureSpaUrlObserver();
    });
  }

  let urlWatchObserver = null;
  function ensureSpaUrlObserver() {
    if (urlWatchObserver || !document.documentElement) return;
    urlWatchObserver = new MutationObserver(() => {
      if (location.href !== lastCheckedUrl) {
        lastCheckedUrl = location.href;
        if (cachedState) {
          applyStateEvaluation(cachedState, location.href);
        } else {
          evaluateCurrentUrl();
        }
      }
    });
    urlWatchObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  evaluateCurrentUrl();
  ensureSpaUrlObserver();

  window.addEventListener('__cloudfire_nav_pending__', (e) => {
    const nextUrl = e?.detail;
    if (!nextUrl || !cachedState || !cachedState.initialized) return;
    const rule = findMatchingRule(nextUrl, cachedState.rules);
    if (rule && isRuleLocked(rule, Date.now(), cachedState.sessionNonce)) {
      hideDocument(cachedState.theme);
    }
  });

  window.addEventListener('__cloudfire_nav__', () => evaluateCurrentUrl());
  window.addEventListener('hashchange', () => evaluateCurrentUrl(), true);
  window.addEventListener('popstate', () => evaluateCurrentUrl(), true);
  window.addEventListener('pagehide', () => {
    if (!cachedState || !cachedState.initialized) return;
    if (findMatchingRule(location.href, cachedState.rules) && document.documentElement) {
      document.documentElement.removeAttribute('data-cf-open');
    }
  });
  window.addEventListener('pageshow', () => evaluateCurrentUrl());
  document.addEventListener('prerenderingchange', () => evaluateCurrentUrl());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      evaluateCurrentUrl();
    }
  });

  setInterval(() => {
    if (location.href !== lastCheckedUrl) {
      evaluateCurrentUrl();
    }
  }, 60);

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.cloudfireState) {
      cachedState = changes.cloudfireState.newValue || null;
      applyStateEvaluation(cachedState, location.href);
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'CF_FORCE_LOCK' && msg.payload) {
      if (!msg.url || msg.url === location.href || lastCheckedUrl === msg.url) {
        renderShield(msg.payload);
      } else {
        evaluateCurrentUrl();
      }
      sendResponse({ ok: true });
      return;
    }
    if (msg && msg.type === 'CF_REEVALUATE') {
      evaluateCurrentUrl();
      sendResponse({ ok: true });
      return;
    }
  });
})();
