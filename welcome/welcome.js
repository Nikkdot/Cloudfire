import { sha256Hex } from '../utils/core.js';

(async () => {
  const existing = await chrome.storage.local.get(['cloudfireState']);
  if (existing?.cloudfireState?.theme === 'light') {
    document.documentElement.classList.remove('dark');
  }
})();

document.getElementById('welcomeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const panelPassword = document.getElementById('panelPassword').value.trim();
  const globalPin = document.getElementById('globalPin').value.trim();
  const errBox = document.getElementById('errBox');

  if (panelPassword.length < 3) {
    errBox.textContent = 'Panel password must be at least 3 characters.';
    return;
  }
  if (globalPin.length < 2) {
    errBox.textContent = 'Global PIN must be at least 2 characters.';
    return;
  }

  const existing = await chrome.storage.local.get(['cloudfireState', 'cloudfireSecrets']);
  const prevState = existing?.cloudfireState || {};
  const prevSecrets = existing?.cloudfireSecrets || {};

  const nextState = {
    initialized: true,
    theme: prevState.theme || 'dark',
    sessionNonce: prevState.sessionNonce || '',
    defaultRelock: prevState.defaultRelock || { value: 15, unit: 'minutes' },
    security: {
      maxAttempts: 5,
      lockoutSeconds: 30,
      idleLockMinutes: 5,
      maskTabTitle: true,
      allowExpireFromLockScreen: true,
      ...(prevState.security || {})
    },
    rules: Array.isArray(prevState.rules) ? prevState.rules : [],
    auditLog: Array.isArray(prevState.auditLog) ? prevState.auditLog : []
  };

  const nextSecrets = {
    panelPasswordHash: await sha256Hex(panelPassword),
    globalPinHash: await sha256Hex(globalPin),
    customPinHashes: { ...(prevSecrets.customPinHashes || {}) }
  };

  await chrome.storage.local.set({ cloudfireState: nextState, cloudfireSecrets: nextSecrets });
  chrome.runtime.sendMessage({ type: 'CF_NOTIFY_EVALUATE' }).catch(() => {});
  document.getElementById('welcomeForm').classList.add('hidden');
  document.getElementById('doneCard').classList.remove('hidden');
});

document.getElementById('closeTabBtn').addEventListener('click', () => {
  window.close();
});
