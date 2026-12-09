const INDEPENDENT_VOWELS: Record<string, string> = {
  "अ": "a",
  "आ": "aa",
  "इ": "i",
  "ई": "ee",
  "उ": "u",
  "ऊ": "oo",
  "ऋ": "ri",
  "ए": "e",
  "ऐ": "ai",
  "ओ": "o",
  "औ": "au",
  "ऑ": "o",
  "ऍ": "e",
};

const CONSONANTS: Record<string, string> = {
  "क": "k",
  "ख": "kh",
  "ग": "g",
  "घ": "gh",
  "ङ": "ng",
  "च": "ch",
  "छ": "chh",
  "ज": "j",
  "झ": "jh",
  "ञ": "ny",
  "ट": "t",
  "ठ": "th",
  "ड": "d",
  "ढ": "dh",
  "ण": "n",
  "त": "t",
  "थ": "th",
  "द": "d",
  "ध": "dh",
  "न": "n",
  "प": "p",
  "फ": "ph",
  "ब": "b",
  "भ": "bh",
  "म": "m",
  "य": "y",
  "र": "r",
  "ल": "l",
  "ळ": "l",
  "व": "v",
  "श": "sh",
  "ष": "sh",
  "स": "s",
  "ह": "h",
};

const NUKTA_CONSONANTS: Record<string, string> = {
  "क\u093C": "q",
  "ख\u093C": "kh",
  "ग\u093C": "gh",
  "ज\u093C": "z",
  "ड\u093C": "d",
  "ढ\u093C": "dh",
  "फ\u093C": "f",
  "य\u093C": "y",
  "क़": "q",
  "ख़": "kh",
  "ग़": "gh",
  "ज़": "z",
  "ड़": "d",
  "ढ़": "dh",
  "फ़": "f",
  "य़": "y",
};

const MATRAS: Record<string, string> = {
  "\u093E": "a", // ा
  "\u093F": "i", // ि
  "\u0940": "ee", // ी
  "\u0941": "u", // ु
  "\u0942": "oo", // ू
  "\u0943": "ri", // ृ
  "\u0945": "e", // ॅ
  "\u0947": "e", // े
  "\u0948": "ai", // ै
  "\u0949": "o", // ॉ
  "\u094B": "o", // ो
  "\u094C": "au", // ौ
};

const HALANT = "\u094D"; // ्
const NUKTA = "\u093C"; // ़
const ANUSVARA = "\u0902"; // ं
const CHANDRABINDU = "\u0901"; // ँ
const VISARGA = "\u0903"; // ः

const DEVANAGARI_DIGITS: Record<string, string> = {
  "०": "0",
  "१": "1",
  "२": "2",
  "३": "3",
  "४": "4",
  "५": "5",
  "६": "6",
  "७": "7",
  "८": "8",
  "९": "9",
};

const PUNCT_MAP: Record<string, string> = {
  "।": ".",
  "॥": ".",
};

const HINGLISH_LOANWORDS: Record<string, string> = {
  "वीडियो": "video",
  "वीडियोज़": "videos",
  "वीडियोज़": "videos",
  "चैनल": "channel",
  "सब्सक्राइब": "subscribe",
  "लाइक": "like",
  "कमेंट": "comment",
  "शेयर": "share",
  "फ़ोन": "phone",
  "फोन": "phone",
  "कैमरा": "camera",
  "मोबाइल": "mobile",
  "एडिटिंग": "editing",
  "ऑडियो": "audio",
  "माइक": "mic",
  "लैपटॉप": "laptop",
  "इंस्टाग्राम": "instagram",
  "यूट्यूब": "youtube",
  "रील्स": "reels",
  "शॉर्ट्स": "shorts",
  "थैंक्यू": "thank you",
  "हेलो": "hello",
};

function isDevanagariConsonantOrNukta(ch: string): boolean {
  return ch in CONSONANTS || ch in NUKTA_CONSONANTS;
}

function isWordContinuation(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 0x0900 && code <= 0x097f && ch !== "।" && ch !== "॥";
}

/**
 * Deterministic offline phonetic transliterator from Hindi Devanagari -> Roman (Hinglish).
 * Preserves existing English words, spacing, punctuation, and timing formatting.
 */
export function transliterateDevanagariToHinglish(input: string): string {
  if (!input) return "";
  const preNormalized = input
    .split(/(\s+)/)
    .map((tok) => HINGLISH_LOANWORDS[tok] ?? tok)
    .join("");
  const chars = Array.from(preNormalized);
  let out = "";
  let i = 0;

  while (i < chars.length) {
    const cur = chars[i];
    const next = chars[i + 1];

    if (cur in DEVANAGARI_DIGITS) {
      out += DEVANAGARI_DIGITS[cur];
      i += 1;
      continue;
    }
    if (cur in PUNCT_MAP) {
      out += PUNCT_MAP[cur];
      i += 1;
      continue;
    }
    if (cur in INDEPENDENT_VOWELS) {
      out += INDEPENDENT_VOWELS[cur];
      i += 1;
      continue;
    }
    if (cur === ANUSVARA || cur === CHANDRABINDU) {
      const bilabial = next && "पफबभम".includes(next);
      out += bilabial ? "m" : "n";
      i += 1;
      continue;
    }
    if (cur === VISARGA) {
      out += "h";
      i += 1;
      continue;
    }

    // Check consonant (+ optional nukta)
    const two = next === NUKTA ? cur + next : null;
    const cons = two && two in NUKTA_CONSONANTS ? NUKTA_CONSONANTS[two] : NUKTA_CONSONANTS[cur] ?? CONSONANTS[cur];
    if (cons !== undefined) {
      const step = two && two in NUKTA_CONSONANTS ? 2 : 1;
      // Special conjuncts: क्ष (ksh), त्र (tr), ज्ञ (gy), श्र (shr)
      const afterIdx = i + step;
      const a0 = chars[afterIdx];
      const a1 = chars[afterIdx + 1];
      if (a0 === HALANT && a1 && isDevanagariConsonantOrNukta(a1)) {
        if (cur === "क" && a1 === "ष") {
          out += "ksh";
          i = afterIdx + 1;
          // Check vowel/halant after ष
          const n0 = chars[i + 1];
          if (n0 && n0 in MATRAS) {
            out += MATRAS[n0];
            i += 2;
          } else if (n0 === HALANT) {
            i += 2;
          } else if (isWordContinuation(n0)) {
            out += "a";
            i += 1;
          } else {
            out += "a";
            i += 1;
          }
          continue;
        }
        if (cur === "ज" && a1 === "ञ") {
          out += "gy";
          i = afterIdx + 1;
          const n0 = chars[i + 1];
          if (n0 && n0 in MATRAS) {
            out += MATRAS[n0];
            i += 2;
          } else if (n0 === HALANT) {
            i += 2;
          } else {
            out += "a";
            i += 1;
          }
          continue;
        }
        // Normal conjunct consonant with halant drops inherent 'a'
        out += cons;
        i = afterIdx + 1;
        continue;
      }

      if (a0 === HALANT) {
        out += cons;
        i = afterIdx + 1;
        continue;
      }

      if (a0 && a0 in MATRAS) {
        // Shorten trailing final long-i in casual Hinglish ("की" -> "ki", "मेरी" -> "meri", except single syllable if desired)
        let m = MATRAS[a0];
        if (a0 === "\u0940" && !isWordContinuation(chars[afterIdx + 1])) {
          m = "i";
        }
        out += cons + m;
        i = afterIdx + 1;
        continue;
      }

      // Inherent 'a' with Hindi word-final schwa deletion unless it's a single consonant word ("न" -> "na")
      const hasPrevWordChar = i > 0 && isWordContinuation(chars[i - 1]);
      const hasNextWordChar = isWordContinuation(a0);
      const isModifierNext = a0 === ANUSVARA || a0 === CHANDRABINDU || a0 === VISARGA;

      if (hasNextWordChar || isModifierNext || !hasPrevWordChar) {
        // If next char has halant/matra wait: if it's middle of word followed by consonant+vowel, check schwa
        out += cons + "a";
      } else {
        out += cons;
      }
      i = afterIdx;
      continue;
    }

    // Matra orphaned or plain Latin/punctuation/space
    if (cur in MATRAS) {
      out += MATRAS[cur];
    } else if (cur !== HALANT && cur !== NUKTA) {
      out += cur;
    }
    i += 1;
  }

  return out.replace(/\s+/g, " ").trim();
}

export function containsDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}
