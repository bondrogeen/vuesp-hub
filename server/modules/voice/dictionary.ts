export interface IVoiceReplacement {
  from: string;
  to: string;
}

export interface IVoiceDictionaryOptions {
  customWords?: string;
  replacements?: string;
}

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

const escapeRegex = (value: string): string => value.replace(REGEX_SPECIALS, '\\$&');

const splitPhrase = (value: string): string[] => value.trim().split(/\s+/).filter(Boolean);

const phrasePattern = (phrase: string): string => {
  const parts = splitPhrase(phrase);
  if (!parts.length) return '';
  return parts.map(escapeRegex).join('\\s+');
};

const boundaryPattern = (phrase: string): RegExp | null => {
  const inner = phrasePattern(phrase);
  if (!inner) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])${inner}(?![\\p{L}\\p{N}])`, 'giu');
};

export const parseCustomWords = (raw: string): string[] => {
  if (!raw || typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const words: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith('#')) continue;
    for (const part of trimmedLine.split(/[,;]+/)) {
      const word = part.trim();
      if (!word || word.startsWith('#')) continue;
      const key = word.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      words.push(word);
    }
  }
  return words;
};

export const parseReplacements = (raw: string): IVoiceReplacement[] => {
  if (!raw || typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const replacements: IVoiceReplacement[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith('#')) continue;
    let from = '';
    let to = '';
    const arrow = trimmedLine.indexOf('=>');
    if (arrow >= 0) {
      from = trimmedLine.slice(0, arrow).trim();
      to = trimmedLine.slice(arrow + 2).trim();
    } else {
      const equal = trimmedLine.indexOf('=');
      if (equal < 0) continue;
      from = trimmedLine.slice(0, equal).trim();
      to = trimmedLine.slice(equal + 1).trim();
    }
    if (!from || !to) continue;
    const key = from.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    replacements.push({ from, to });
  }
  return replacements;
};

const scriptOf = (value: string): 'latin' | 'cyrillic' | 'mixed' | 'none' => {
  const hasLatin = /\p{Script=Latin}/u.test(value);
  const hasCyrillic = /\p{Script=Cyrillic}/u.test(value);
  if (hasLatin && hasCyrillic) return 'mixed';
  if (hasLatin) return 'latin';
  if (hasCyrillic) return 'cyrillic';
  return 'none';
};

const levenshtein = (left: string, right: string): number => {
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  const current = new Array<number>(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
    }
    for (let j = 0; j <= right.length; j += 1) previous[j] = current[j] ?? 0;
  }
  return previous[right.length] ?? 0;
};

const similarity = (token: string, word: string): number => {
  const maxLength = Math.max(token.length, word.length);
  if (maxLength === 0) return 1;
  return 1 - levenshtein(token, word) / maxLength;
};

const FUZZY_THRESHOLD = 0.6;

const applyPhraseReplacement = (
  text: string,
  phrase: string,
  replacement: string,
): string => {
  const pattern = boundaryPattern(phrase);
  if (!pattern) return text;
  return text.replace(pattern, () => replacement);
};

const correctWords = (text: string, customWords: string[]): string => {
  if (!customWords.length) return text;

  const phrases = customWords.filter(word => /\s/.test(word.trim()));
  const singleWords = customWords
    .filter(word => !/\s/.test(word.trim()) && word.trim().length >= 3)
    .map(word => ({
      word: word.trim(),
      lower: word.trim().toLowerCase(),
      script: scriptOf(word.trim()),
    }))
    .filter(entry => entry.script === 'latin' || entry.script === 'cyrillic');

  let result = text;
  for (const phrase of phrases) {
    result = applyPhraseReplacement(result, phrase, phrase.trim());
  }
  if (!singleWords.length) return result;

  return result.replace(/[\p{L}\p{N}]+/gu, token => {
    if (token.length < 3) return token;
    const tokenLower = token.toLowerCase();
    const tokenScript = scriptOf(token);
    if (tokenScript !== 'latin' && tokenScript !== 'cyrillic') return token;

    const exact = singleWords.find(entry => entry.lower === tokenLower);
    if (exact) return exact.word;

    let bestWord = '';
    let bestSimilarity = -1;
    let hasTie = false;
    for (const entry of singleWords) {
      if (entry.script !== tokenScript) continue;
      if (entry.lower === tokenLower) return entry.word;
      const score = similarity(tokenLower, entry.lower);
      if (score < FUZZY_THRESHOLD) continue;
      if (score > bestSimilarity + 1e-9) {
        bestSimilarity = score;
        bestWord = entry.word;
        hasTie = false;
      } else if (Math.abs(score - bestSimilarity) <= 1e-9 && entry.lower !== bestWord.toLowerCase()) {
        hasTie = true;
      }
    }
    if (!bestWord || hasTie) return token;
    return bestWord;
  });
};

export const applyVoiceDictionary = (
  text: string,
  options: IVoiceDictionaryOptions,
): string => {
  if (!text) return text;
  const customWordsRaw = options.customWords ?? '';
  const replacementsRaw = options.replacements ?? '';
  if (!customWordsRaw.trim() && !replacementsRaw.trim()) return text;

  let result = text;
  for (const replacement of parseReplacements(replacementsRaw)) {
    result = applyPhraseReplacement(result, replacement.from, replacement.to);
  }
  result = correctWords(result, parseCustomWords(customWordsRaw));
  return result;
};

const PROMPT_LIMIT = 500;

export const buildAsrPrompt = (rawCustomWords: string): string => {
  const words = parseCustomWords(rawCustomWords);
  if (!words.length) return '';
  const prompt = `Словарь: ${words.join(', ')}`;
  if (prompt.length <= PROMPT_LIMIT) return prompt;
  return `${prompt.slice(0, PROMPT_LIMIT - 1)}…`;
};
