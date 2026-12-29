const LEET = { '@': 'a', '4': 'a', '3': 'e', '1': 'i', '0': 'o', '5': 's' };

export function normalizeText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200B-\u200F\u2060\uFEFF]/g, '')
    .replace(/[^\p{L}\p{N}@]/gu, '');
}

export function normalizeBio(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200B-\u200F\u2060\uFEFF]/g, '')
    .replace(/[^\p{L}\p{N}@]/gu, '');
}

export function scoreText(rawText, rules) {
  const text = normalizeBio(rawText);
  if (!text) return { score: 0, reasons: [] };
  let score = 0;
  const reasons = [];
  for (const rule of Array.isArray(rules) ? rules : []) {
    const terms = (rule.terms || []).map(normalizeBio).filter(Boolean);
    if (!terms.length) continue;
    if (terms.every((term) => text.includes(term))) {
      const weight = Math.max(1, Math.min(200, Number(rule.weight) || 0));
      score += weight;
      reasons.push(`${rule.id || 'rule'}: ${(rule.terms || []).join('+')} (+${weight})`);
    }
  }
  return { score, reasons };
}

export function parseRules(raw, fallback = []) {
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw || '');
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function extractUrlsAndText(msg) {
  const parts = [msg.text || '', msg.caption || ''];
  const entities = [...(msg.entities || []), ...(msg.caption_entities || [])];
  for (const entity of entities) {
    if (entity.type === 'text_link' && entity.url) parts.push(entity.url);
    if ((entity.type === 'url' || entity.type === 'text_link') && msg.text) {
      parts.push(msg.text.slice(entity.offset, entity.offset + entity.length));
    }
  }
  const joined = parts.join(' ');
  const links = [...joined.matchAll(/(?:https?:\/\/|t\.me\/|telegram\.me\/)[^\s<>]+/gi)].map((m) => m[0]);
  const bareLinks = [...joined.matchAll(/\b[a-z0-9][a-z0-9-]{0,40}\.(?:com|net|org|xyz|top|cc|io|app|site|online|vip|fun|club|info|link|live|shop|icu|cn|ru|work|click|cloud|pro|biz|me)(?:\/[^\s]*)?\b/gi)].map((m) => m[0]);
  const hasLink = links.length + bareLinks.length > 0 || entities.some((e) => e.type === 'url' || e.type === 'text_link');
  return { text: parts[0] || parts[1] || joined, joined, links, hasLink };
}

export function extractDomains(text) {
  const domains = new Set();
  for (const match of String(text || '').matchAll(/(?:https?:\/\/)?((?:t\.me|telegram\.me)\/[^\s/@]+|[a-z0-9](?:[a-z0-9-]*\.)+[a-z]{2,}(?:\/[^\s]*)?)/gi)) {
    domains.add(match[1].toLowerCase().replace(/^https?:\/\//, ''));
  }
  return [...domains].slice(0, 10);
}

export function extractHandleCandidates(text) {
  return [...String(text || '').matchAll(/@([A-Za-z0-9_]{5,32})/g)].map((m) => m[1].toLowerCase()).slice(0, 10);
}

export function leetHint(text) {
  return normalizeText(text).replace(/[@13450]/g, (c) => LEET[c] || c);
}
