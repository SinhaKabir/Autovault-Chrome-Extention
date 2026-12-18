/**
 * AutoVault Pure Vault & Domain Rules
 * Origin normalization, username normalization, duplicate detection, and sorting/filtering.
 */

/**
 * Normalize a website URL or origin strictly to scheme + host + non-default port.
 * Rejects non-HTTP(S) schemes so unrelated or unsafe origins are never merged or authorized.
 */
export function normalizeOrigin(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Extract readable hostname (plus non-standard port if any) from a normalized origin.
 */
export function getDisplayDomain(originOrUrl) {
  const normalized = normalizeOrigin(originOrUrl);
  if (!normalized) return String(originOrUrl || '');
  try {
    const parsed = new URL(normalized);
    return parsed.host;
  } catch {
    return normalized;
  }
}

/**
 * Normalize username by trimming leading and trailing whitespace.
 */
export function normalizeUsername(username) {
  if (typeof username !== 'string') return '';
  return username.trim();
}

/**
 * Determine whether an origin is explicitly authorized.
 * Uses exact normalized origin comparison to prevent cross-domain confusion.
 */
export function isOriginAuthorized(authorizedWebsites, rawOrigin) {
  const origin = normalizeOrigin(rawOrigin);
  if (!origin || !Array.isArray(authorizedWebsites)) return false;
  return authorizedWebsites.some((entry) => entry && entry.website === origin);
}

/**
 * Authorize a website origin cleanly (idempotent if already present).
 */
export function authorizeWebsiteList(authorizedWebsites, rawOrigin, now = Date.now()) {
  const origin = normalizeOrigin(rawOrigin);
  if (!origin) {
    throw new Error('Invalid website origin.');
  }
  const existingList = Array.isArray(authorizedWebsites) ? authorizedWebsites : [];
  const existing = existingList.find((entry) => entry && entry.website === origin);
  if (existing) {
    return {
      list: existingList,
      added: false,
      record: existing,
    };
  }

  const record = {
    website: origin,
    domain: getDisplayDomain(origin),
    authorizedAt: now,
  };

  return {
    list: [...existingList, record],
    added: true,
    record,
  };
}

/**
 * Revoke website authorization without deleting saved credentials.
 */
export function revokeWebsiteFromList(authorizedWebsites, rawOrigin) {
  const origin = normalizeOrigin(rawOrigin);
  if (!origin || !Array.isArray(authorizedWebsites)) {
    return Array.isArray(authorizedWebsites) ? authorizedWebsites : [];
  }
  return authorizedWebsites.filter((entry) => entry && entry.website !== origin);
}

/**
 * Match decrypted credential records according to Section 4 rules:
 * One credential record per normalized website origin + trimmed username.
 *
 * Returns an action plan:
 * - 'unchanged' (Case 1: same website + same username + same password)
 * - 'update'    (Case 2: same website + same username + different password)
 * - 'insert'    (Case 3 & 4: new username on same site, or different site)
 */
export function planCredentialUpsert(decryptedEntries, incoming, now = Date.now()) {
  const website = normalizeOrigin(incoming.website);
  if (!website) {
    throw new Error('Invalid website origin.');
  }

  const username = normalizeUsername(incoming.username);
  const password = typeof incoming.password === 'string' ? incoming.password : '';
  if (!username) {
    throw new Error('Username is required.');
  }
  if (!password) {
    throw new Error('Password is required.');
  }

  const match = decryptedEntries.find(
    (item) => item.website === website && normalizeUsername(item.username) === username
  );

  if (!match) {
    return {
      action: 'insert',
      website,
      username,
      password,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: now,
    };
  }

  if (match.password === password) {
    return {
      action: 'unchanged',
      existingId: match.id,
      website,
      username,
      password,
      lastUsedAt: now,
    };
  }

  return {
    action: 'update',
    existingId: match.id,
    website,
    username,
    password,
    createdAt: match.createdAt,
    updatedAt: now,
    lastUsedAt: now,
  };
}

/**
 * Filter and sort vault items for dashboard rendering.
 */
export function filterAndSortCredentials(items, { search = '', websiteFilter = 'all', sortBy = 'updated' } = {}) {
  const query = search.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (websiteFilter && websiteFilter !== 'all' && item.website !== websiteFilter) {
      return false;
    }
    if (!query) return true;
    const domain = getDisplayDomain(item.website).toLowerCase();
    const username = (item.username || '').toLowerCase();
    return domain.includes(query) || item.website.toLowerCase().includes(query) || username.includes(query);
  });

  const sorted = [...filtered];
  if (sortBy === 'alpha') {
    sorted.sort((a, b) => {
      const domA = getDisplayDomain(a.website).toLowerCase();
      const domB = getDisplayDomain(b.website).toLowerCase();
      if (domA !== domB) return domA.localeCompare(domB);
      return (a.username || '').toLowerCase().localeCompare((b.username || '').toLowerCase());
    });
  } else {
    sorted.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }
  return sorted;
}

/**
 * Compute summary dashboard statistics.
 */
export function computeVaultStats(credentials, authorizedWebsites, now = Date.now()) {
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const recentlyUpdated = credentials.filter((c) => now - (c.updatedAt || 0) <= sevenDaysMs).length;
  return {
    totalAccounts: credentials.length,
    totalAuthorizedWebsites: authorizedWebsites.length,
    recentlyUpdated,
  };
}
