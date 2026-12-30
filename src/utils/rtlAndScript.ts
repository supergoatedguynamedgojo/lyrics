import type { LyricLine, LyricWord, SongTrack, TextDirection } from '../types/lyrics';

export interface TranslationLanguage {
  code: string;
  label: string;
}

export const TRANSLATION_LANGUAGES: TranslationLanguage[] = [
  { code: 'en', label: 'English' },
  { code: 'ur', label: 'Urdu' },
  { code: 'ar', label: 'Arabic' },
  { code: 'hi', label: 'Hindi' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'tr', label: 'Turkish' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
];

// Unicode ranges for RTL scripts (Hebrew, Arabic, Urdu/Persian extensions, Syriac, Thaana, N'Ko, Presentation Forms)
const RTL_CHAR_RE =
  /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u07BF\u07C0-\u07FF\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

// Cursive-joining Arabic/Urdu/Persian scripts where letterSpacing MUST be 0 and words must never be split mid-glyph
const ARABIC_SCRIPT_RE =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

// Urdu-specific Nastaliq characters
const URDU_SPECIFIC_RE = /[\u0679\u0688\u0691\u06BA\u06D2\u06D3\u06C1\u06C2\u06C3\u06BE\u067E\u0686\u06AF\u0698]/;

// Strong Latin / LTR character check for first-strong BiDi heuristic
const LTR_CHAR_RE = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0900-\u097F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;

// Non-Latin scripts that benefit from romanization
const NON_LATIN_RE =
  /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0900-\u097F\u0370-\u03FF\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\uFB50-\uFDFF\uFE70-\uFEFF]/;

export function hasRtlCharacters(text: string): boolean {
  return RTL_CHAR_RE.test(text);
}

export function hasArabicScript(text: string): boolean {
  return ARABIC_SCRIPT_RE.test(text);
}

export function isUrduScript(text: string): boolean {
  return URDU_SPECIFIC_RE.test(text);
}

export function hasNonLatinScript(text: string): boolean {
  return NON_LATIN_RE.test(text);
}

/**
 * Resolves text direction using an explicit user override or first-strong Unicode BiDi detection.
 */
export function detectTextDirection(
  text: string,
  override: TextDirection = 'auto'
): 'ltr' | 'rtl' {
  if (override === 'rtl') return 'rtl';
  if (override === 'ltr') return 'ltr';
  if (!text) return 'ltr';

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (RTL_CHAR_RE.test(ch)) return 'rtl';
    if (LTR_CHAR_RE.test(ch)) return 'ltr';
  }
  return 'ltr';
}

/**
 * Appends crisp Arabic/Urdu webfonts when rendering cursive RTL text so ligatures join properly.
 */
export function resolveFontFamilyForText(baseFamily: string, text: string): string {
  if (!hasArabicScript(text)) return baseFamily;
  if (isUrduScript(text)) {
    return `"Vazirmatn", "Noto Naskh Arabic", "Noto Nastaliq Urdu", ${baseFamily}`;
  }
  return `"Vazirmatn", "Noto Naskh Arabic", ${baseFamily}`;
}

/**
 * Checks whether the track as a whole contains mostly RTL lyrics.
 */
export function detectTrackDirection(
  lines: Pick<LyricLine, 'text'>[],
  override: TextDirection = 'auto'
): 'ltr' | 'rtl' {
  if (override === 'rtl') return 'rtl';
  if (override === 'ltr') return 'ltr';
  let rtlCount = 0;
  let ltrCount = 0;
  for (const line of lines) {
    if (!line.text.trim()) continue;
    if (detectTextDirection(line.text, 'auto') === 'rtl') rtlCount++;
    else ltrCount++;
  }
  return rtlCount > ltrCount ? 'rtl' : 'ltr';
}

/**
 * Derives a display copy of a track where romanized lines replace primary text while
 * preserving exact original line timing and proportional word spans.
 */
export function buildRomanizedTrack(track: SongTrack): SongTrack {
  const hasAny = track.lines.some((l) => Boolean(l.romanized && l.romanized.trim()));
  if (!hasAny) return track;

  const lines: LyricLine[] = track.lines.map((line) => {
    const rom = line.romanized?.trim();
    if (!rom) return line;

    const tokens = rom.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return line;

    const lineStart = line.startMs;
    const lineDur = Math.max(200, line.endMs - lineStart);
    const totalChars = tokens.reduce((sum, t) => sum + Math.max(1, t.length), 0);

    let cursor = lineStart;
    const words: LyricWord[] = tokens.map((tok, idx) => {
      const share = Math.max(1, tok.length) / totalChars;
      const wStart = cursor;
      const wEnd = idx === tokens.length - 1 ? line.endMs : Math.round(cursor + lineDur * share);
      cursor = wEnd;
      return {
        text: tok,
        startMs: wStart,
        endMs: Math.max(wStart + 40, wEnd),
        syllables: [{ text: tok, startMs: wStart, endMs: Math.max(wStart + 40, wEnd) }],
      };
    });

    return {
      ...line,
      text: rom,
      words,
    };
  });

  // If the original track had syllable timing, romanized replacement is honestly word-synced
  return {
    ...track,
    syncTier: track.syncTier === 'syllable' ? 'word' : track.syncTier,
    lines,
  };
}

// Offline phonetic transliteration fallback when no AI key is configured
const CHAR_MAP: Record<string, string> = {
  // Arabic / Urdu / Persian
  '\u0627': 'a', '\u0622': 'aa', '\u0623': 'a', '\u0625': 'i', '\u0624': 'o', '\u0626': 'y',
  '\u0621': "'", '\u0628': 'b', '\u067E': 'p', '\u062A': 't', '\u0679': 't', '\u062B': 's',
  '\u062C': 'j', '\u0686': 'ch', '\u062D': 'h', '\u062E': 'kh', '\u062F': 'd', '\u0688': 'd',
  '\u0630': 'z', '\u0631': 'r', '\u0691': 'r', '\u0632': 'z', '\u0698': 'zh', '\u0633': 's',
  '\u0634': 'sh', '\u0635': 's', '\u0636': 'z', '\u0637': 't', '\u0638': 'z', '\u0639': "'a",
  '\u063A': 'gh', '\u0641': 'f', '\u0642': 'q', '\u0643': 'k', '\u06A9': 'k', '\u06AF': 'g',
  '\u0644': 'l', '\u0645': 'm', '\u0646': 'n', '\u06BA': 'n', '\u0648': 'o', '\u0647': 'h',
  '\u06C1': 'h', '\u06BE': 'h', '\u0629': 'a', '\u06C3': 'a', '\u064A': 'y', '\u06CC': 'i',
  '\u06D2': 'e', '\u0649': 'a', '\u064E': 'a', '\u064F': 'u', '\u0650': 'i', '\u0651': '',
  '\u0652': '', '\u064B': 'an', '\u064C': 'un', '\u064D': 'in', '\u0670': 'a', '\u060C': ',',
  '\u061B': ';', '\u061F': '?',
  // Devanagari basics
  '\u0905': 'a', '\u0906': 'aa', '\u0907': 'i', '\u0908': 'ee', '\u0909': 'u', '\u090A': 'oo',
  '\u090F': 'e', '\u0910': 'ai', '\u0913': 'o', '\u0914': 'au',
  '\u0915': 'ka', '\u0916': 'kha', '\u0917': 'ga', '\u0918': 'gha', '\u091A': 'cha',
  '\u091B': 'chha', '\u091C': 'ja', '\u091D': 'jha', '\u091F': 'ta', '\u0920': 'tha',
  '\u0921': 'da', '\u0922': 'dha', '\u0923': 'na', '\u0924': 'ta', '\u0925': 'tha',
  '\u0926': 'da', '\u0927': 'dha', '\u0928': 'na', '\u092A': 'pa', '\u092B': 'pha',
  '\u092C': 'ba', '\u092D': 'bha', '\u092E': 'ma', '\u092F': 'ya', '\u0930': 'ra',
  '\u0932': 'la', '\u0935': 'va', '\u0936': 'sha', '\u0937': 'sha', '\u0938': 'sa',
  '\u0939': 'ha', '\u093E': 'a', '\u093F': 'i', '\u0940': 'ee', '\u0941': 'u',
  '\u0942': 'oo', '\u0947': 'e', '\u0948': 'ai', '\u094B': 'o', '\u094C': 'au',
  '\u094D': '', '\u0902': 'n', '\u0901': 'n', '\u0903': 'h',
  // Cyrillic basics
  'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'yo', 'ж': 'zh', 'з': 'z',
  'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r',
  'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'kh', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch',
  'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya',
  'А': 'A', 'Б': 'B', 'В': 'V', 'Г': 'G', 'Д': 'D', 'Е': 'E', 'Ё': 'Yo', 'Ж': 'Zh', 'З': 'Z',
  'И': 'I', 'Й': 'Y', 'К': 'K', 'Л': 'L', 'М': 'M', 'Н': 'N', 'О': 'O', 'П': 'P', 'Р': 'R',
  'С': 'S', 'Т': 'T', 'У': 'U', 'Ф': 'F', 'Х': 'Kh', 'Ц': 'Ts', 'Ч': 'Ch', 'Ш': 'Sh', 'Щ': 'Shch',
  'Ъ': '', 'Ы': 'Y', 'Ь': '', 'Э': 'E', 'Ю': 'Yu', 'Я': 'Ya',
  // Hebrew basics
  '\u05D0': 'a', '\u05D1': 'b', '\u05D2': 'g', '\u05D3': 'd', '\u05D4': 'h', '\u05D5': 'v',
  '\u05D6': 'z', '\u05D7': 'ch', '\u05D8': 't', '\u05D9': 'y', '\u05DB': 'k', '\u05DA': 'kh',
  '\u05DC': 'l', '\u05DE': 'm', '\u05DD': 'm', '\u05E0': 'n', '\u05DF': 'n', '\u05E1': 's',
  '\u05E2': "'a", '\u05E4': 'p', '\u05E3': 'f', '\u05E6': 'ts', '\u05E5': 'ts', '\u05E7': 'q',
  '\u05E8': 'r', '\u05E9': 'sh', '\u05EA': 't',
};

export function transliterateFallback(text: string): string {
  if (!text || !hasNonLatinScript(text)) return text;
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    out += ch in CHAR_MAP ? CHAR_MAP[ch] : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}
