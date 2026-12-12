/**
 * House-knowledge matching, keyword generation, and splitting a
 * pasted or uploaded house guide into entries Kyle reviews.
 * Matching does not call the network.
 */

const STOP = new Set(`
  a an the is are was were be been being
  what whats where when why how who whom which
  do does did doing
  i me my we our you your
  to of for and or in on at it this that
  can could please there here from with about
  any anything something just
`.trim().split(/\s+/));

export const KB_CATEGORIES = Object.freeze([
  'house_rules',
  'pool_spa',
  'appliances',
  'parking',
  'wifi_tech',
  'checkin_checkout',
  'emergency',
  'pet_policy',
  'noise_policy',
  'custom',
]);

const CATEGORY_HINTS = [
  ['wifi_tech', /\b(wi[\s-]?fi|internet|router|television|\btv\b|remote|plugs?|outlets?|charg(?:e|er|ing))\b/i],
  ['pool_spa', /\b(pool|spa|hot tub|heater)\b/i],
  ['parking', /\b(park(?:ing)?|garage|driveway)\b/i],
  ['checkin_checkout', /\b(check[\s-]?in|check[\s-]?out|arrival|departure)\b/i],
  ['emergency', /\b(emergency|fire|extinguisher|hospital|ambulance)\b/i],
  ['pet_policy', /\b(pets?|dogs?|cats?)\b/i],
  ['noise_policy', /\b(noise|quiet hours|party)\b/i],
  ['appliances', /\b(oven|stove|dishwasher|washer|dryer|grill|thermostat|microwave|fridge|refrigerator)\b/i],
  ['house_rules', /\b(rules?|trash|smoking|garbage|recycling)\b/i],
];

export function allowedCategory(value) {
  return KB_CATEGORIES.includes(value) ? value : 'custom';
}

export function guessCategory(text) {
  const hay = String(text || '');
  for (const [category, pattern] of CATEGORY_HINTS) {
    if (pattern.test(hay)) return category;
  }
  return 'custom';
}

export function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[^a-z0-9']+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function significantTokens(value) {
  return normalizeText(value)
    .split(' ')
    .map(token => token.replace(/'/g, ''))
    .filter(token => token.length >= 3 && !STOP.has(token));
}

function keywordList(provided) {
  if (Array.isArray(provided)) return provided;
  if (typeof provided === 'string') return provided.split(',');
  return [];
}

export function scoreEntry(question, entry) {
  const qTokens = significantTokens(question);
  const entryTokens = new Set([
    ...significantTokens(entry?.question),
    ...keywordList(entry?.keywords).flatMap(keyword => significantTokens(keyword)),
  ]);
  if (!qTokens.length || !entryTokens.size) {
    return { score: 0, coverage: 0, overlap: 0 };
  }
  const overlap = qTokens.filter(token => entryTokens.has(token)).length;
  const coverage = overlap / qTokens.length;
  return { score: overlap * 10 + coverage, coverage, overlap };
}

/**
 * Return the one entry that clearly is this question.
 * An entry matches its own question even when it has no keywords.
 * Returns null when nothing qualifies, or when two entries tie,
 * so the model can choose with the full guide in front of it.
 */
export function directMatch(question, entries) {
  const list = Array.isArray(entries) ? entries : [];
  const norm = normalizeText(question);
  if (!norm) return null;

  const exact = list.filter(entry => normalizeText(entry?.question) === norm);
  if (exact.length >= 1) return exact[0];

  const ranked = list
    .map(entry => ({ entry, ...scoreEntry(question, entry) }))
    .filter(row => row.coverage === 1 && row.overlap >= 1)
    .sort((a, b) => b.score - a.score);

  if (ranked.length === 1) return ranked[0].entry;
  return null;
}

/** All entries when the guide is small, otherwise the closest few. */
export function contextEntries(question, entries, { small = 40, limit = 12 } = {}) {
  const list = (Array.isArray(entries) ? entries : []).filter(entry => entry && entry.is_active !== false);
  if (list.length <= small) return list;
  return list
    .map(entry => ({ entry, ...scoreEntry(question, entry) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(row => row.entry);
}

export function generateKeywords(question, answer) {
  const tokens = significantTokens(`${question || ''} ${answer || ''}`)
    .filter(token => token.length >= 4);
  return [...new Set(tokens)].slice(0, 12);
}

export function keywordsFor(question, answer, provided) {
  const extra = keywordList(provided)
    .flatMap(item => significantTokens(item))
    .filter(token => token.length >= 3);
  return [...new Set([...extra, ...generateKeywords(question, answer)])].slice(0, 20);
}

function cleanLine(line) {
  return String(line || '').replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
}

function entryFrom(question, answer) {
  const q = cleanLine(question).slice(0, 200);
  const a = String(answer || '').replace(/[ \t]+\n/g, '\n').trim().slice(0, 4000);
  if (!q || !a) return null;
  return {
    question: q,
    answer: a,
    category: guessCategory(`${q}\n${a}`),
    keywords: generateKeywords(q, a),
  };
}

function splitMarkdown(text) {
  return text.split(/\n(?=#{1,3}\s+)/).map(part => {
    const lines = part.trim().split('\n');
    return { question: lines[0], answer: lines.slice(1).join('\n').trim() };
  });
}

function splitQa(text) {
  return text.split(/\n(?=\s*Q:\s+)/i).map(block => {
    const body = block.trim().replace(/^Q:\s*/i, '');
    const match = body.match(/^(.*?)\n\s*A:\s*([\s\S]*)$/i);
    if (match) return { question: match[1], answer: match[2] };
    const lines = body.split('\n');
    return { question: lines[0], answer: lines.slice(1).join('\n') };
  });
}

function splitBlocks(text) {
  const blocks = text.split(/\n{2,}/).map(block => block.trim()).filter(Boolean);
  const chunks = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    const next = blocks[i + 1];
    if (lines.length === 1 && lines[0].length <= 80 && next && next.length > lines[0].length) {
      chunks.push({ question: lines[0], answer: next });
      i += 1;
      continue;
    }
    if (lines.length >= 2 && lines[0].length <= 120) {
      chunks.push({ question: lines[0], answer: lines.slice(1).join('\n') });
      continue;
    }
    const sentence = block.split(/(?<=[.!?])\s+/)[0];
    const rest = block.slice(sentence.length).trim();
    chunks.push({ question: sentence, answer: rest || sentence });
  }
  return chunks;
}

/** Turn a house guide into draft entries. Nothing is saved here. */
export function splitGuide(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim();
  if (!text) return [];

  let chunks;
  if (/^#{1,3}\s+\S/m.test(text)) chunks = splitMarkdown(text);
  else if (/(^|\n)\s*Q:\s+\S/i.test(text)) chunks = splitQa(text);
  else chunks = splitBlocks(text);

  const entries = [];
  for (const chunk of chunks) {
    const entry = entryFrom(chunk.question, chunk.answer);
    if (entry) entries.push(entry);
    if (entries.length >= 60) break;
  }
  return entries;
}
