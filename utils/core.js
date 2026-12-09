const SALT = 'cloudfire-v1-salt::';

export async function sha256Hex(input) {
  const data = new TextEncoder().encode(SALT + String(input));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function relockToMs(relock) {
  if (!relock || relock.unit === 'never' || !relock.value || relock.value <= 0) {
    return null;
  }
  const map = {
    seconds: 1000,
    minutes: 60 * 1000,
    hours: 60 * 60 * 1000
  };
  return relock.value * (map[relock.unit] || 60000);
}

export function formatRelockLabel(relock) {
  if (!relock || relock.unit === 'never' || !relock.value || relock.value <= 0) {
    return 'Until browser closes';
  }
  const singular = relock.unit.slice(0, -1);
  return relock.value + ' ' + (relock.value === 1 ? singular : relock.unit);
}

export function isLocalFileUrl(raw) {
  const trimmed = (raw || '').trim();
  return (
    trimmed.toLowerCase().startsWith('file://') ||
    trimmed.startsWith('/') ||
    /^[a-zA-Z]:[\\/]/.test(trimmed)
  );
}

export function normalizeFilePath(raw) {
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

export function parseUrlSafe(raw) {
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

export function normalizePattern(rawInput, scope) {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return '';
  if (scope === 'file' || isLocalFileUrl(trimmed)) {
    return normalizeFilePath(trimmed);
  }
  const parsed = parseUrlSafe(trimmed);
  if (!parsed) return trimmed.toLowerCase();
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (scope === 'domain') {
    return host;
  }
  const pathname = parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/, '');
  return safeDecodeUri(host + pathname + parsed.search + parsed.hash);
}

export function detectScopeSuggestion(rawUrl) {
  if (isLocalFileUrl(rawUrl)) return 'file';
  const parsed = parseUrlSafe(rawUrl);
  if (!parsed) return 'domain';
  const hasRoute = (parsed.pathname && parsed.pathname !== '/') || Boolean(parsed.search) || Boolean(parsed.hash);
  return hasRoute ? 'exact' : 'domain';
}

export function deriveRuleLabel(rawUrl, scope) {
  if (scope === 'file' || isLocalFileUrl(rawUrl)) {
    const norm = normalizeFilePath(rawUrl);
    const parts = norm.split('/').filter(Boolean);
    return parts[parts.length - 1] || 'Local File';
  }
  const parsed = parseUrlSafe(rawUrl);
  if (!parsed) return rawUrl;
  const host = parsed.hostname.replace(/^www\./, '');
  if (scope === 'domain') return host;
  const route = parsed.pathname + parsed.search + parsed.hash;
  if (route === '/' || !route) return host;
  return host + (route.length > 26 ? route.slice(0, 24) + '...' : route);
}

export function doesRuleMatchUrl(rule, targetUrl) {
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

export function findMatchingRule(targetUrl, rules) {
  const matches = (rules || []).filter((r) => doesRuleMatchUrl(r, targetUrl));
  if (matches.length === 0) return null;
  const order = { exact: 0, file: 1, domain: 2 };
  matches.sort((a, b) => (order[a.scope] ?? 9) - (order[b.scope] ?? 9));
  return matches[0];
}

export function isRuleLocked(rule, now = Date.now(), activeSessionNonce = null) {
  if (!rule || !rule.enabled || rule.expired) return false;
  if (rule.unlockedUntil === null || rule.unlockedUntil === undefined) return true;
  if (rule.unlockedUntil === -1) {
    if (activeSessionNonce && rule.unlockedSessionNonce && rule.unlockedSessionNonce !== activeSessionNonce) {
      return true;
    }
    return false;
  }
  return now >= rule.unlockedUntil;
}
