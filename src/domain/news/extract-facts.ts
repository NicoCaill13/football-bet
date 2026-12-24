import { normalizeName } from '../identity/identity-resolution';
import { Instant } from '../shared/instant';
import { CALENDAR_WORDS, returnDate, statedEnd } from './calendar-words';
import {
  ExtractedFact,
  NewsCategory,
  NewsStatus,
  TextRange,
} from './news-fact';

/** Bump on any change of the rules: extractions are archived per version and never rewritten. */
export const NEWS_RULES_VERSION = 'news-rules-v1';

export type RulesLanguage = 'fr' | 'en';

export function isRulesLanguage(language: string): language is RulesLanguage {
  return language === 'fr' || language === 'en';
}

const TOKEN = String.raw`(?:\p{Lu}\.|\p{Lu}[\p{L}'’-]+)`;
const PARTICLE = '(?:de|da|dos|van|der|den|di|el|al|bin|la|le)';
const NAME = String.raw`${TOKEN}(?:\s+(?:${PARTICLE}\s+){0,2}${TOKEN}){0,3}`;
const NAMES = String.raw`(${NAME}(?:(?:\s*,\s*(?:and\s+|et\s+)?|\s+(?:and|et|&)\s+)${NAME})*)`;
/** "Name (thigh) is ..." or "Name, our captain, is ...". */
const ASIDE = String.raw`(?:\s*\([^)]*\)|\s*,[^,.]{1,60},)?`;

interface Rule {
  readonly pattern: RegExp;
  readonly status: NewsStatus;
}

const rule = (source: string, status: NewsStatus): Rule => ({
  pattern: new RegExp(source, 'gu'),
  status,
});

/** Present or future only. Negated forms do not match unless they are listed explicitly. */
const EN_BE = String.raw`\s+(?:is|are|remains?|will\s+be|has\s+been|have\s+been)\s+(?:also\s+|still\s+)?`;
const FR_BE = String.raw`\s+(?:est|sont|sera|seront|reste|restent)\s+(?:aussi\s+|toujours\s+|encore\s+)?`;

const RULES: Readonly<Record<RulesLanguage, readonly Rule[]>> = {
  en: [
    rule(
      NAMES +
        ASIDE +
        EN_BE +
        String.raw`(?:ruled\s+out|sidelined|unavailable|not\s+available|suspended|injured|absent|out\s+(?:for|until|injured|with|against))(?!\p{L})`,
      'OUT',
    ),
    rule(
      NAMES +
        ASIDE +
        String.raw`\s+(?:will\s+(?:also\s+)?miss|misses)(?!\p{L})`,
      'OUT',
    ),
    rule(String.raw`(?<!\p{L})(?:is|are|be)\s+without\s+` + NAMES, 'OUT'),
    rule(
      NAMES +
        ASIDE +
        EN_BE +
        String.raw`(?:a\s+(?:major\s+)?doubt|doubtful)(?!\p{L})`,
      'DOUBTFUL',
    ),
    rule(
      NAMES +
        ASIDE +
        String.raw`(?:${EN_BE}(?:available|back)|\s+(?:returns|will\s+return))(?!\p{L})(?!\s+(?:in|to)\s+(?:full\s+)?training)`,
      'AVAILABLE',
    ),
  ],
  fr: [
    rule(
      NAMES +
        ASIDE +
        FR_BE +
        String.raw`(?:forfaits?|absente?s?|indisponibles?|suspendue?s?|blessée?s?)(?!\p{L})`,
      'OUT',
    ),
    rule(
      NAMES +
        ASIDE +
        String.raw`\s+(?:manquera|manqueront|ne\s+jouera\s+pas|ne\s+joueront\s+pas|(?:n['’]est|ne\s+sera|ne\s+seront|ne\s+sont)\s+pas\s+disponibles?)(?!\p{L})`,
      'OUT',
    ),
    rule(
      String.raw`(?<!\p{L})(?:sera|seront|serons|est|sont|sommes)\s+(?:sans\s+|privée?s?\s+(?:de\s+|d['’]))` +
        NAMES,
      'OUT',
    ),
    rule(
      NAMES + ASIDE + FR_BE + String.raw`incertaine?s?(?!\p{L})`,
      'DOUBTFUL',
    ),
    rule(
      NAMES +
        ASIDE +
        FR_BE +
        String.raw`(?:disponibles?|de\s+retour)(?!\p{L})(?!\s+à\s+l['’]entra[iî]nement)`,
      'AVAILABLE',
    ),
  ],
};

const HEADINGS: readonly {
  readonly pattern: RegExp;
  readonly status: NewsStatus;
}[] = [
  {
    pattern:
      /^[\s•*-]*(?:absents?|forfaits?|indisponibles?|blessés?|suspendus?|injured|unavailable|suspended|ruled out|out)\s*:\s*/iu,
    status: 'OUT',
  },
  {
    pattern: /^[\s•*-]*(?:incertains?|doubtful|doubts?)\s*:\s*/iu,
    status: 'DOUBTFUL',
  },
];

const SUSPENSION = /\b(?:suspen\w*|banned|red card|carton rouge)\b/;
const INJURY =
  /\b(?:injur\w*|knock|hamstring|strain|fracture\w*|surgery|bless\w*|lesion\w*|entorse|operation|opere)\b/;

/** Capitalized words that open a sentence or give a role, never part of a name. */
const NOT_A_NAME = new Set(
  (
    'the our both but and also however captain defender midfielder forward striker goalkeeper ' +
    'winger coach manager le la les notre nos mais et aussi capitaine defenseur milieu attaquant ' +
    'gardien ailier entraineur we he they il ils nous on this that ce cette players joueurs team equipe ' +
    'suspendu blesse forfait absent touche injured suspended club shop store stadium tickets ' +
    'boutique billetterie stade'
  ).split(' '),
);

/** Sentences as [start, end) ranges, trimmed. An initial ("J. Smith") does not end a sentence. */
export function splitSentences(text: string): TextRange[] {
  const out: TextRange[] = [];
  const push = (from: number, to: number) => {
    const raw = text.slice(from, to);
    const start = from + (raw.length - raw.trimStart().length);
    const end = from + raw.trimEnd().length;
    if (end > start) out.push({ start, end });
  };
  let from = 0;
  for (const m of text.matchAll(
    /\r?\n|(?<!(?<!\p{L})\p{Lu})[.!?]+(?=\s|$)/gu,
  )) {
    const to = m.index + m[0].length;
    push(from, to);
    from = to;
  }
  push(from, text.length);
  return out;
}

function cleanName(raw: string, excluded: ReadonlySet<string>): string | null {
  const words = raw.trim().split(/\s+/);
  while (words.length > 0) {
    const word = normalizeName(words[0]);
    if (!NOT_A_NAME.has(word) && !CALENDAR_WORDS.has(word)) break;
    words.shift();
  }
  const name = words.join(' ').replace(/['’]s$/u, '');
  const normalized = normalizeName(name);
  if (normalized.length < 2 || excluded.has(normalized)) return null;
  if (normalized.split(' ').some((w) => CALENDAR_WORDS.has(w))) return null;
  return name;
}

/**
 * "Le Lensois Jean Petit": an article and a capitalized word before the name usually point to
 * another club. No list of demonyms: the shape alone refuses, also for the issuer's own players.
 */
function hasEpithet(before: string, names: string): boolean {
  const first = names.split(/\s*,|\s+et\s/u)[0];
  const words = `${before.slice(-4)}${first}`.match(
    /(?:^|\s)(?:[Ll][ea]\s+|[Ll]['’])(\p{Lu}[\p{L}'’-]+)\s+\p{Lu}/u,
  );
  return words !== null && !NOT_A_NAME.has(normalizeName(words[1]));
}

function categoryOf(text: string): NewsCategory {
  const normalized = normalizeName(text);
  if (SUSPENSION.test(normalized)) return 'SUSPENSION';
  return INJURY.test(normalized) ? 'INJURY' : 'UNSPECIFIED';
}

const contains = (normalized: string, names: Iterable<string>): boolean => {
  for (const n of names) {
    if (n !== '' && ` ${normalized} `.includes(` ${n} `)) return true;
  }
  return false;
};

const splitNames = (list: string): string[] =>
  list.split(/\s*,\s*(?:and\s+|et\s+)?|\s+(?:and|et|&)\s+/u);

/**
 * Deterministic extraction of availability facts about the issuing club. Precision first: a
 * question, a conditional, a negation or a sentence whose subject is another club yields nothing.
 */
export function extractFacts(input: {
  readonly text: string;
  readonly language: RulesLanguage;
  readonly publishedAt: Instant;
  /** Normalized names of the issuer and of its opponents: never players. */
  readonly issuerNames: readonly string[];
  readonly opponentNames: readonly string[];
}): ExtractedFact[] {
  const { text, publishedAt } = input;
  const excluded = new Set([...input.issuerNames, ...input.opponentNames]);
  const facts: ExtractedFact[] = [];

  for (const range of splitSentences(text)) {
    const sentence = text.slice(range.start, range.end);
    if (sentence.endsWith('?')) continue;
    const end = statedEnd(sentence, publishedAt);
    const seen = new Set<string>();
    const add = (raw: string, status: NewsStatus, category: NewsCategory) => {
      const playerName = cleanName(raw, excluded);
      if (playerName === null || seen.has(playerName)) return;
      seen.add(playerName);
      // "Back on 12 January" states an absence until that date.
      const back =
        status === 'AVAILABLE' ? returnDate(sentence, publishedAt) : null;
      facts.push({
        playerName,
        category,
        status: back === null ? status : 'OUT',
        evidence: range,
        statedEnd: back === null ? end : { kind: 'DATE', at: back },
      });
    };

    const heading = HEADINGS.find((h) => h.pattern.test(sentence));
    if (heading) {
      const title = sentence.match(heading.pattern)?.[0] ?? '';
      const list = sentence.slice(title.length).replace(/[.!]+$/u, '');
      // Separators inside parentheses belong to the reason, not to the list.
      for (const item of list.split(
        /[,;](?![^(]*\))|\s+(?:and|et)\s+(?![^(]*\))/u,
      )) {
        const name = item.match(
          new RegExp(String.raw`^\s*(${NAME})\s*(?:\([^)]*\))?\s*$`, 'u'),
        );
        if (name) add(name[1], heading.status, categoryOf(`${title} ${item}`));
      }
      continue;
    }

    for (const { pattern, status } of RULES[input.language]) {
      for (const m of sentence.matchAll(pattern)) {
        const before = sentence.slice(0, m.index);
        const without = /\s(?:without\s|sans\s|privée?s?\s+d)/u.test(m[0]);
        // "Lens will be without X", "Lens defender X is": the fact is about the other club.
        const scope = without ? before : (before.split(',').pop() ?? '');
        if (contains(normalizeName(scope), input.opponentNames)) continue;
        if (input.language === 'fr' && hasEpithet(before, m[1])) continue;
        for (const name of splitNames(m[1])) {
          add(name, status, categoryOf(sentence));
        }
      }
    }
  }
  return facts;
}
