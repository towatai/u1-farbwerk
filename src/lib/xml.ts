/**
 * Small, linear-time XML helpers for untrusted 3MF XML.
 * They avoid whole-document lazy regexes that can go quadratic on malformed input.
 */

export interface XmlElement {
  attrs: string;
  body: string;
  start: number;
  end: number;
  selfClosing: boolean;
}

export interface IterateResult {
  count: number;
  truncated: boolean;
}

function isNameChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 45 ||
    code === 46 ||
    code === 58 ||
    code === 95
  );
}

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

/** Finds the `>` that closes an opening tag, respecting quoted attribute values. */
function findTagEnd(xml: string, from: number): number {
  let quote = 0;
  for (let i = from; i < xml.length; i++) {
    const code = xml.charCodeAt(i);
    if (quote) {
      if (code === quote) quote = 0;
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 62) {
      return i;
    }
  }
  return -1;
}

/**
 * Iterates over `<tag ...>...</tag>` or `<tag .../>` elements without storing
 * all matches. Nested elements of the same tag are skipped using a depth count.
 */
export function forEachElement(
  xml: string,
  tag: string,
  callback: (element: XmlElement) => boolean | void,
  maxElements = 200_000,
): IterateResult {
  const needle = `<${tag}`;
  let cursor = 0;
  let count = 0;
  while (cursor < xml.length) {
    const open = xml.indexOf(needle, cursor);
    if (open < 0) break;
    const afterName = open + needle.length;
    if (afterName < xml.length && isNameChar(xml.charCodeAt(afterName))) {
      cursor = afterName;
      continue;
    }
    const tagEnd = findTagEnd(xml, afterName);
    if (tagEnd < 0) break;
    let attrsEnd = tagEnd;
    while (attrsEnd > afterName && isSpace(xml.charCodeAt(attrsEnd - 1))) attrsEnd--;
    const selfClosing = xml.charCodeAt(attrsEnd - 1) === 47;
    const attrs = xml.slice(afterName, selfClosing ? attrsEnd - 1 : attrsEnd);
    if (selfClosing) {
      count++;
      if (callback({ attrs, body: '', start: open, end: tagEnd + 1, selfClosing: true }) === false) {
        return { count, truncated: true };
      }
      if (count >= maxElements) return { count, truncated: true };
      cursor = tagEnd + 1;
      continue;
    }
    // Find the matching closing tag, tolerating nested same-name elements.
    const closeNeedle = `</${tag}`;
    let depth = 1;
    let scan = tagEnd + 1;
    let closeStart = -1;
    let closeEnd = -1;
    while (scan < xml.length) {
      const nextOpen = xml.indexOf(needle, scan);
      const nextClose = xml.indexOf(closeNeedle, scan);
      if (nextClose < 0) break;
      if (nextOpen >= 0 && nextOpen < nextClose) {
        const n = nextOpen + needle.length;
        if (n >= xml.length || !isNameChar(xml.charCodeAt(n))) {
          const end = findTagEnd(xml, n);
          if (end < 0) break;
          let e = end;
          while (e > n && isSpace(xml.charCodeAt(e - 1))) e--;
          if (xml.charCodeAt(e - 1) !== 47) depth++;
          scan = end + 1;
          continue;
        }
      }
      const nameEnd = nextClose + closeNeedle.length;
      if (nameEnd < xml.length && isNameChar(xml.charCodeAt(nameEnd))) {
        scan = nameEnd;
        continue;
      }
      const end = findTagEnd(xml, nameEnd);
      if (end < 0) break;
      depth--;
      if (depth === 0) {
        closeStart = nextClose;
        closeEnd = end + 1;
        break;
      }
      scan = end + 1;
    }
    if (closeStart < 0) break;
    count++;
    if (callback({ attrs, body: xml.slice(tagEnd + 1, closeStart), start: open, end: closeEnd, selfClosing: false }) === false) {
      return { count, truncated: true };
    }
    if (count >= maxElements) return { count, truncated: true };
    cursor = closeEnd;
  }
  return { count, truncated: false };
}

/** Iterates over opening/self-closing tags of one kind without reading bodies. */
export function forEachOpenTag(
  xml: string,
  tag: string,
  callback: (attrs: string, start: number, end: number) => boolean | void,
  maxTags = 5_000_000,
): IterateResult {
  const needle = `<${tag}`;
  let cursor = 0;
  let count = 0;
  while (cursor < xml.length) {
    const open = xml.indexOf(needle, cursor);
    if (open < 0) break;
    const afterName = open + needle.length;
    if (afterName < xml.length && isNameChar(xml.charCodeAt(afterName))) {
      cursor = afterName;
      continue;
    }
    const tagEnd = findTagEnd(xml, afterName);
    if (tagEnd < 0) break;
    let attrsEnd = tagEnd;
    while (attrsEnd > afterName && isSpace(xml.charCodeAt(attrsEnd - 1))) attrsEnd--;
    const selfClosing = xml.charCodeAt(attrsEnd - 1) === 47;
    count++;
    if (callback(xml.slice(afterName, selfClosing ? attrsEnd - 1 : attrsEnd), open, tagEnd + 1) === false) {
      return { count, truncated: true };
    }
    if (count >= maxTags) return { count, truncated: true };
    cursor = tagEnd + 1;
  }
  return { count, truncated: false };
}

export function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of tag.matchAll(re)) {
    attrs[match[1]] = match[2] ?? match[3] ?? '';
  }
  return attrs;
}

export function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (whole, n: string) => {
      const code = parseInt(n, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? safeCodePoint(code, whole) : whole;
    })
    .replace(/&#(\d+);/g, (whole, n: string) => {
      const code = parseInt(n, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? safeCodePoint(code, whole) : whole;
    })
    .replace(/&amp;/g, '&');
}

function safeCodePoint(code: number, fallback: string): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}
