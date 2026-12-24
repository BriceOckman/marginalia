/**
 * Web-backed Ask fallback: everything needed to detect "the document doesn't
 * contain the answer" and answer from general knowledge + live web sources.
 *
 * Deliberately free of Electron imports so it can be unit-tested, and kept
 * separate from src/util.js (the renderer cannot import from electron/lib).
 * The blocklist below is mirrored in src/util.js's external-link rendering —
 * keep the two in sync.
 *
 * Trusted-source policy: the fallback answers from reputable sources only.
 * The model is instructed (TRUSTED_SOURCE_POLICY) to prefer established
 * publishers — major news organizations, official documentation, academic
 * publishers, government and standards bodies, and expert references such as
 * Wikipedia or MDN — and to never cite reddit.com, Quora, Yahoo Answers,
 * social-media posts, or other low-trust forums. BLOCKED_HOSTS enforces the
 * same list again on the way out: annotation links and model-emitted links to
 * those hosts are dropped, never rendered clickable.
 */

/** Hosts that are never linked as web sources, matched with subdomains. */
export const BLOCKED_HOSTS = [
  'reddit.com',
  'quora.com',
  'answers.yahoo.com',
  'facebook.com',
  'twitter.com',
  'x.com',
  'instagram.com',
  'tiktok.com',
  'threads.net',
  'pinterest.com',
  'tumblr.com',
  '4chan.org',
];

/**
 * True when the URL's host is (or is under) a blocked host. Non-http(s) URLs
 * and unparseable values are treated as blocked: they are never linkified.
 */
export function isBlockedSource(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    return true;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return BLOCKED_HOSTS.some(
    (blocked) => host === blocked || host.endsWith(`.${blocked}`)
  );
}

/**
 * The first line the document-grounded Ask call must emit when the provided
 * text does not contain the answer. A fixed marker beats phrase-matching the
 * model's prose: it is deterministic to detect and trivial to strip.
 */
export const CANNOT_ANSWER_MARKER = '[[NOT_IN_TEXT]]';

/**
 * Instruction appended to the document-grounded Ask system prompt. The marker
 * line is never shown to the reader: explain() intercepts it and runs the
 * web-backed fallback instead.
 */
export const CANNOT_ANSWER_INSTRUCTION =
  ` If the provided text does not contain the answer, do not guess and do not ` +
  `hedge: start your reply with the exact line ${CANNOT_ANSWER_MARKER} on its ` +
  `own line, then add one sentence saying what is missing.`;

/**
 * Split a document-grounded reply into its cannot-answer note, or null when
 * the model answered from the text. Returns the note with the marker stripped.
 */
export function extractCannotAnswer(text) {
  const match = /^\s*\[\[NOT_IN_TEXT\]\]\s*\n?([\s\S]*)$/.exec(String(text ?? ''));
  if (!match) return null;
  return match[1].trim();
}

/**
 * What counts as trustworthy for the web-backed answer. Shared by the system
 * prompt (guidance) and the link filtering below (enforcement).
 */
export const TRUSTED_SOURCE_POLICY =
  'Draw on reputable sources only: established news organizations, official ' +
  'product and API documentation, academic publishers, government and ' +
  'standards bodies, and expert references such as Wikipedia, Britannica, or ' +
  'MDN. Never cite or link reddit.com, Quora, Yahoo Answers, social-media ' +
  'posts, or other low-trust forums and social sites — if a claim is only ' +
  'sourced there, treat it as unverified and say so.';

/**
 * System prompt for the web-backed fallback call. It replaces the
 * document-grounded prompt (no [p. N] citation rules: there is no document),
 * keeps the "cite only quotes and specific facts" sparseness rule, and asks
 * for Markdown links so the renderer can style web sources distinctly.
 */
export const WEB_FALLBACK_SYSTEM =
  'You are a careful research assistant helping a student. The document they ' +
  'are reading did not contain the answer to their question, so answer from ' +
  'your own knowledge combined with the live web search results provided. ' +
  'Be accurate and concrete; never invent facts. ' +
  TRUSTED_SOURCE_POLICY +
  ' When you state a specific fact or figure that came from a web source, ' +
  'link it inline as a Markdown link [label](url) pointing at the source ' +
  'page, right after the claim — exactly as you would cite a document, but ' +
  'with a real URL. Only cite quotes and specific facts — never your own ' +
  'explanations or reasoning. Explain at the level of a smart reader new to ' +
  'this subject. Lead with the direct answer, then unpack it. Keep it under ' +
  'roughly 300 words unless the question needs more.';

/** The OpenRouter web-search plugin: live results, no new credentials. */
export function webSearchPlugin(maxResults = 5) {
  return [{ id: 'web', max_results: maxResults }];
}

/**
 * Trusted source links from OpenRouter's url_citation annotations. Drops
 * blocked hosts, non-http(s) URLs, duplicates, and anything the model already
 * linked inline, so the appended Sources list never repeats or launders.
 */
export function webSourceLinks(annotations, text = '') {
  const body = String(text ?? '');
  const seen = new Set();
  const links = [];
  for (const annotation of annotations ?? []) {
    if (annotation?.type !== 'url_citation') continue;
    const url = annotation.url_citation?.url;
    const title = annotation.url_citation?.title;
    if (!url || seen.has(url)) continue;
    if (isBlockedSource(url)) continue;
    if (body.includes(url)) continue;
    seen.add(url);
    links.push({ url, title: title?.trim() || url });
  }
  return links;
}

/** Escape the Markdown link syntax out of an untrusted title/URL. */
function escapeLinkText(value) {
  return String(value).replace(/[\[\]()]/g, '\\$&');
}

function escapeLinkUrl(value) {
  return String(value).replace(/[\s()]/g, (c) => encodeURIComponent(c));
}

/** Append a Markdown Sources list; returns the text unchanged when empty. */
export function appendSourcesSection(text, links) {
  if (!links?.length) return text;
  // Titles come from web pages: without escaping, a title containing
  // `](https://evil.example)` injects an attacker-chosen link.
  const lines = links.map(({ url, title }) => `- [${escapeLinkText(title)}](${escapeLinkUrl(url)})`);
  return `${String(text).replace(/\s+$/, '')}\n\n**Sources:**\n${lines.join('\n')}`;
}
