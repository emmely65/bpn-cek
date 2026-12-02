/**
 * Indonesian & Javanese cadastral name phonetic normalizer (Ejaan Lama <-> EYD).
 *
 * Bridges common BPN archive spelling differences between 2002-2004 physical Buku Tanah/SU
 * and modern KKP databases without corrupting numeric identifiers (NIB / Nomor Hak).
 *
 * Examples matched seamlessly:
 * - "radjo"      <-> "RAJO", "SURAJO"      (dj -> j)
 * - "soewito"    <-> "SUWITO"              (oe -> u)
 * - "soetjipto"  <-> "SUCIPTO"             (oe -> u, tj -> c)
 * - "jepriyanto" <-> "JEFRIANTO"           (f/v -> p, iy/y -> i)
 * - "mochamad"   <-> "MUHAMMAD", "MUHAMAD" (moh/moch/mukh -> muh, double consonants -> single)
 * - "djuwarni"   <-> "JUWARNI"             (dj -> j)
 */

/**
 * Normalize a single token: leaves pure digit strings untouched, normalizes alphabetic words.
 * @param {string} token
 * @returns {string}
 */
export function normalizePhoneticToken(token) {
  const clean = String(token ?? '').trim().toLowerCase();
  if (!clean) return '';

  // Never alter pure numbers or numeric codes
  if (!/[a-z]/.test(clean)) {
    return clean;
  }

  // Strip apostrophes and punctuation inside names (e.g. syafi'i -> syafii, h. -> h)
  let s = clean.replace(/['`’.,\-()]/g, '');
  if (!s) return '';

  // Standardize common Muhammad variants
  s = s.replace(/^m(?:o|u)(?:ch|kh|h)am+ad$/, 'muhamad');
  s = s.replace(/^m(?:o|u)(?:ch|kh|h)d?$/, 'muh');

  // Old Dutch-Indonesian orthography (Van Ophuijsen / Soewandi -> EYD)
  s = s
    .replace(/dj/g, 'j')
    .replace(/tj/g, 'c')
    .replace(/nj/g, 'ny')
    .replace(/sj/g, 'sy')
    .replace(/oe/g, 'u')
    .replace(/ch/g, 'kh');

  // Common Javanese/Indonesian BPN phonetic swaps (F/V <-> P, Y <-> I)
  s = s
    .replace(/[fv]/g, 'p')
    .replace(/iy/g, 'i')
    .replace(/yi/g, 'i')
    .replace(/y/g, 'i');

  // Collapse consecutive identical letters (e.g. muhammad -> muhamad, syafii -> syafi)
  s = s.replace(/([a-z])\1+/g, '$1');

  return s;
}

/**
 * Convert an entire string into space-separated normalized phonetic tokens.
 * @param {string} text
 * @returns {string}
 */
export function toPhoneticText(text) {
  const raw = String(text ?? '').trim().toLowerCase();
  if (!raw) return '';
  return raw
    .split(/\s+/)
    .map(normalizePhoneticToken)
    .filter(Boolean)
    .join(' ');
}

/**
 * Match all query tokens against raw haystack first, falling back to phonetic haystack
 * when the query contains alphabetic characters.
 *
 * @param {string} rawHaystack Lowercased raw text
 * @param {string} query User search query
 * @param {string} [phoneticHaystack] Precomputed toPhoneticText(rawHaystack)
 * @returns {boolean}
 */
export function matchesSmartTokens(rawHaystack, query, phoneticHaystack) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;

  const hay = String(rawHaystack ?? '').toLowerCase();
  const rawTokens = q.split(/\s+/).filter(Boolean);

  let exactMatch = true;
  for (let i = 0; i < rawTokens.length; i += 1) {
    if (!hay.includes(rawTokens[i])) {
      exactMatch = false;
      break;
    }
  }
  if (exactMatch) return true;

  // Fallback to phonetic matching only when query contains letters
  if (!/[a-z]/i.test(q)) return false;

  const pHay = phoneticHaystack ?? toPhoneticText(hay);
  const pTokens = rawTokens.map(normalizePhoneticToken).filter(Boolean);
  if (pTokens.length === 0) return false;

  for (let i = 0; i < pTokens.length; i += 1) {
    if (!pHay.includes(pTokens[i])) return false;
  }
  return true;
}
