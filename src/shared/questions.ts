/**
 * The question set in the body of a consultation: the layout, the reader and
 * the writer.
 *
 * A consultation is an issue whose type sets `questions: true` in
 * `.lpm/config.yml`. Its body asks a senior developer or engineer a numbered
 * set of questions. Each question has a level-2 heading, and its parts have
 * level-3 headings with fixed names:
 *
 * ```markdown
 * ## Q1. Which store holds the retry queue?
 *
 * ### Why it matters
 * ### What must be answered
 * ### How to collect the answer
 * ### Known unknowns
 * ### Options
 *
 * #### A. PostgreSQL table
 *
 * - Pro: The queue and the payment write share one transaction.
 * - Con: The queue is in the database that causes most failures.
 *
 * ### Recommendation
 *
 * Option A. <justification>
 *
 * ### Answer
 *
 * - Choice: A. PostgreSQL table
 * - Answered by: Ana Ruiz (RS-1), 2026-11-27
 *
 * <comment of the person who answered>
 * ```
 *
 * The person who answers writes only the section "Answer". `withAnswer`
 * rewrites that one section and leaves every other line of the body as it was.
 *
 * The reader and the writer are here, and import nothing from core, so that
 * the `lpm questions` command, `lpm check` and the web app read and write one
 * format. The reader stops at the activity marker, because the activity
 * section belongs to the engine.
 */
import { ACTIVITY_MARKER } from './activity.js';

/** The parts of a question that the reader recognises by their heading. */
export type QuestionPart = 'why' | 'what' | 'how' | 'unknowns' | 'options' | 'recommendation' | 'answer';

/** The heading that the template writes for each part, in the order of the template. */
export const QUESTION_PART_HEADINGS: Readonly<Record<QuestionPart, string>> = {
  why: 'Why it matters',
  what: 'What must be answered',
  how: 'How to collect the answer',
  unknowns: 'Known unknowns',
  options: 'Options',
  recommendation: 'Recommendation',
  answer: 'Answer',
};

/** Each heading text, in lower case, that the reader accepts for a part. */
const PART_ALIASES: Readonly<Record<string, QuestionPart>> = {
  'why it matters': 'why',
  'why this matters': 'why',
  'why it is important': 'why',
  'what must be answered': 'what',
  'what needs to be answered': 'what',
  'what to answer': 'what',
  'how to collect the answer': 'how',
  'how to collect the information': 'how',
  'how to collect': 'how',
  'known unknowns': 'unknowns',
  unknowns: 'unknowns',
  options: 'options',
  recommendation: 'recommendation',
  'recommended answer': 'recommendation',
  answer: 'answer',
};

export interface QuestionOption {
  /** The capital letter that names the option, for example `A`. */
  key: string;
  title: string;
  /** The text of the option, without the pro and con lines. */
  description: string;
  pros: string[];
  cons: string[];
}

export interface QuestionAnswer {
  /** The key of the chosen option, or null when the answer chose no option. */
  choice: string | null;
  /** The text after "Answered by:", or null when the line is absent. */
  by: string | null;
  /** The free text of the answer. */
  comment: string;
}

export interface Question {
  /** The number in the heading: 2 for "## Q2. …". */
  number: number;
  /** The heading text after the number. */
  title: string;
  /** The text between the heading and the first part. */
  intro: string;
  why: string;
  what: string;
  how: string;
  unknowns: string;
  /** The text in "Options" before the first option. */
  optionsNote: string;
  options: QuestionOption[];
  /** The full text of "Recommendation". */
  recommendation: string;
  /** The option that the first line of "Recommendation" names ("Option B"), or null. */
  recommended: string | null;
  /** The parts with a heading that the reader does not recognise, in body order. */
  extra: Array<{ heading: string; text: string }>;
  /** Null when the question has no section "Answer". */
  answer: QuestionAnswer | null;
}

/** A piece of the body: text outside the questions, or one question. */
export type QuestionBlock = { kind: 'text'; text: string } | { kind: 'question'; question: Question };

export interface QuestionSet {
  /** The whole body before the activity section, in order. */
  blocks: QuestionBlock[];
  /** The questions only, in body order. */
  questions: Question[];
}

/** What a person gives to answer one question. */
export interface AnswerInput {
  /** The key of the chosen option, or null to choose none. */
  choice: string | null;
  comment: string;
  /** The name and the date that the line "Answered by:" records. Null or absent writes no line. */
  by?: string | null;
}

// -- Reading ------------------------------------------------------------------

const QUESTION_HEADING_RE = /^(?:Q|Question\s+)(\d+)\s*[.):-]?\s*(.*)$/i;
const OPTION_HEADING_RE = /^(?:Option\s+)?([A-Z])\s*[.):-]\s*(.*)$/;
const PRO_CON_RE = /^\s{0,3}[-*+]\s+(?:\*\*)?(pros?|cons?)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i;
const CHOICE_RE = /^\s{0,3}(?:[-*+]\s+)?(?:\*\*)?choice(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i;
const BY_RE = /^\s{0,3}(?:[-*+]\s+)?(?:\*\*)?answered by(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i;
const RECOMMENDED_RE = /\bOption\s+([A-Z])(?![A-Za-z0-9])/;
const KEY_RE = /^([A-Z])(?![A-Za-z0-9])/;

interface Heading {
  level: number;
  title: string;
}

interface Section {
  /** The line of the heading. */
  start: number;
  /** The line after the last line of the section. */
  end: number;
  title: string;
}

/** The body before the activity marker, and the rest. */
function splitProse(body: string): { prose: string; rest: string } {
  const at = body.indexOf(ACTIVITY_MARKER);
  return at === -1 ? { prose: body, rest: '' } : { prose: body.slice(0, at), rest: body.slice(at) };
}

/** The heading on each line, or null. A line inside a fenced code block is never a heading. */
function scanHeadings(lines: string[]): Array<Heading | null> {
  let fence: string | null = null;
  return lines.map((raw) => {
    const line = raw.replace(/\r$/, '');
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1]?.[0];
    if (marker) {
      if (fence === null) fence = marker;
      else if (marker === fence) fence = null;
      return null;
    }
    if (fence !== null) return null;
    const match = /^\s{0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/.exec(line);
    return match ? { level: match[1]!.length, title: (match[2] ?? '').trim() } : null;
  });
}

/**
 * The sections with a heading of `level` between the lines `from` and `to`.
 * A heading of a higher rank (a lower level) ends a section and starts none.
 */
function sectionsAt(heads: Array<Heading | null>, from: number, to: number, level: number): Section[] {
  const sections: Section[] = [];
  let open: Section | null = null;
  for (let line = from; line < to; line++) {
    const head = heads[line];
    if (!head || head.level > level) continue;
    if (open) {
      open.end = line;
      sections.push(open);
      open = null;
    }
    if (head.level === level) open = { start: line, end: to, title: head.title };
  }
  if (open) sections.push(open);
  return sections;
}

function textOf(lines: string[], from: number, to: number): string {
  return lines
    .slice(from, to)
    .map((line) => line.replace(/\r$/, ''))
    .join('\n')
    .trim();
}

function partOf(title: string): QuestionPart | null {
  const key = title
    .toLowerCase()
    .replace(/[*_`]/g, '')
    .replace(/[.:?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return PART_ALIASES[key] ?? null;
}

/** The number and the title of a question heading, or null for another heading. */
function questionHeading(title: string): { number: number; title: string } | null {
  const match = QUESTION_HEADING_RE.exec(title);
  return match ? { number: Number(match[1]), title: match[2]!.trim() } : null;
}

function parseOption(lines: string[], section: Section, position: number): QuestionOption {
  const named = OPTION_HEADING_RE.exec(section.title);
  const option: QuestionOption = {
    key: named ? named[1]! : String.fromCharCode(65 + position),
    title: named ? named[2]!.trim() : section.title,
    description: '',
    pros: [],
    cons: [],
  };
  const description: string[] = [];
  let last: string[] | null = null;
  for (const raw of lines.slice(section.start + 1, section.end)) {
    const line = raw.replace(/\r$/, '');
    const match = PRO_CON_RE.exec(line);
    if (match) {
      last = match[1]!.toLowerCase().startsWith('pro') ? option.pros : option.cons;
      last.push(match[2]!.trim());
      continue;
    }
    // An indented line continues the pro or the con above it.
    if (last && /^\s{2,}\S/.test(line) && !/^\s{0,3}[-*+]\s/.test(line)) {
      last[last.length - 1] = `${last[last.length - 1]} ${line.trim()}`.trim();
      continue;
    }
    last = null;
    description.push(line);
  }
  option.description = description.join('\n').trim();
  return option;
}

function parseAnswer(lines: string[], from: number, to: number): QuestionAnswer {
  const answer: QuestionAnswer = { choice: null, by: null, comment: '' };
  const comment: string[] = [];
  for (const raw of lines.slice(from, to)) {
    const line = raw.replace(/\r$/, '');
    const choice = CHOICE_RE.exec(line);
    if (choice) {
      answer.choice = KEY_RE.exec(choice[1]!.trim())?.[1] ?? null;
      continue;
    }
    const by = BY_RE.exec(line);
    if (by) {
      answer.by = by[1]!.trim() || null;
      continue;
    }
    comment.push(line);
  }
  answer.comment = comment.join('\n').trim();
  return answer;
}

function parseQuestion(
  lines: string[],
  heads: Array<Heading | null>,
  section: Section,
  number: number,
  title: string,
): Question {
  const question: Question = {
    number,
    title,
    intro: '',
    why: '',
    what: '',
    how: '',
    unknowns: '',
    optionsNote: '',
    options: [],
    recommendation: '',
    recommended: null,
    extra: [],
    answer: null,
  };
  const parts = sectionsAt(heads, section.start + 1, section.end, 3);
  question.intro = textOf(lines, section.start + 1, parts[0]?.start ?? section.end);
  for (const part of parts) {
    const kind = partOf(part.title);
    const text = textOf(lines, part.start + 1, part.end);
    switch (kind) {
      case 'why':
      case 'what':
      case 'how':
      case 'unknowns':
        question[kind] = text;
        break;
      case 'options': {
        const options = sectionsAt(heads, part.start + 1, part.end, 4);
        question.optionsNote = textOf(lines, part.start + 1, options[0]?.start ?? part.end);
        question.options = options.map((option, position) => parseOption(lines, option, position));
        break;
      }
      case 'recommendation': {
        question.recommendation = text;
        const first = text.split('\n').find((line) => line.trim()) ?? '';
        question.recommended = RECOMMENDED_RE.exec(first)?.[1] ?? null;
        break;
      }
      case 'answer':
        question.answer = parseAnswer(lines, part.start + 1, part.end);
        break;
      default:
        question.extra.push({ heading: part.title, text });
    }
  }
  return question;
}

/** Read the question set from an issue body. A body with no question gives a set with no questions. */
export function parseQuestionSet(body: string): QuestionSet {
  const lines = splitProse(body).prose.split('\n');
  const heads = scanHeadings(lines);
  const blocks: QuestionBlock[] = [];
  const questions: Question[] = [];
  let textFrom = 0;
  for (const section of sectionsAt(heads, 0, lines.length, 2)) {
    const heading = questionHeading(section.title);
    if (!heading) continue;
    const before = textOf(lines, textFrom, section.start);
    if (before) blocks.push({ kind: 'text', text: before });
    const question = parseQuestion(lines, heads, section, heading.number, heading.title);
    blocks.push({ kind: 'question', question });
    questions.push(question);
    textFrom = section.end;
  }
  const after = textOf(lines, textFrom, lines.length);
  if (after) blocks.push({ kind: 'text', text: after });
  return { blocks, questions };
}

/** True when the question has a chosen option or an answer text. */
export function isAnswered(question: Question): boolean {
  return question.answer !== null && (question.answer.choice !== null || question.answer.comment !== '');
}

/** The questions that have no answer yet. */
export function openQuestions(set: QuestionSet): Question[] {
  return set.questions.filter((question) => !isAnswered(question));
}

// -- Checking -----------------------------------------------------------------

/**
 * What is wrong with the layout of a question set, one sentence for each
 * finding. `lpm check` reports each one as a warning, and the web app shows
 * them above the questions.
 */
export function questionSetProblems(set: QuestionSet): string[] {
  if (!set.questions.length) {
    return ['The body holds no question. Start each question with a heading "## Q1. <question>".'];
  }
  const problems: string[] = [];
  const seen = new Map<number, number>();
  for (const question of set.questions) seen.set(question.number, (seen.get(question.number) ?? 0) + 1);
  for (const [number, count] of seen) {
    if (count > 1) problems.push(`Q${number} is the number of ${count} questions. Give each question its own number.`);
  }
  for (const question of set.questions) {
    const name = `Q${question.number}`;
    if (!question.why) problems.push(`${name} has no section "${QUESTION_PART_HEADINGS.why}".`);
    if (!question.what) problems.push(`${name} has no section "${QUESTION_PART_HEADINGS.what}".`);
    const keys = question.options.map((option) => option.key);
    const repeated = keys.filter((key, index) => keys.indexOf(key) !== index);
    for (const key of new Set(repeated)) {
      problems.push(`${name} has more than one option ${key}. Give each option its own letter.`);
    }
    if (question.options.length && !question.recommendation) {
      problems.push(`${name} has options and no section "${QUESTION_PART_HEADINGS.recommendation}".`);
    } else if (question.options.length && question.recommended === null) {
      problems.push(`The recommendation of ${name} names no option. Start it with "Option <letter>."`);
    } else if (question.recommended !== null && !keys.includes(question.recommended)) {
      problems.push(`The recommendation of ${name} names option ${question.recommended}, and ${name} has no option ${question.recommended}.`);
    }
    const choice = question.answer?.choice ?? null;
    if (choice !== null && !keys.includes(choice)) {
      problems.push(`The answer to ${name} chooses option ${choice}, and ${name} has no option ${choice}.`);
    }
  }
  return problems;
}

// -- Writing ------------------------------------------------------------------

/** The lines of the section "Answer" below its heading, without blank lines around them. */
function answerLines(question: Question, input: AnswerInput): string[] {
  const lines: string[] = [];
  if (input.choice !== null) {
    const option = question.options.find((candidate) => candidate.key === input.choice);
    lines.push(`- Choice: ${input.choice}${option?.title ? `. ${option.title}` : ''}`);
  }
  if (input.by) lines.push(`- Answered by: ${input.by}`);
  const comment = input.comment.trim();
  if (comment) {
    if (lines.length) lines.push('');
    lines.push(...comment.split(/\r?\n/));
  }
  return lines;
}

/** The line after the last line in `from`..`to` that is not blank. */
function contentEnd(lines: string[], from: number, to: number): number {
  let end = to;
  while (end > from && !lines[end - 1]!.trim()) end--;
  return end;
}

/**
 * The body with a new section "Answer" for question `number`. The function
 * replaces the section when the question has one, and adds it at the end of
 * the question when it has none. Every other line stays as it was.
 *
 * Throws an `Error` when the body has no question with that number. Callers
 * check the number and the choice first, so that the person reads a message
 * that names the questions and the options.
 */
export function withAnswer(body: string, number: number, input: AnswerInput): string {
  const { prose, rest } = splitProse(body);
  const lines = prose.split('\n');
  const heads = scanHeadings(lines);
  const section = sectionsAt(heads, 0, lines.length, 2).find(
    (candidate) => questionHeading(candidate.title)?.number === number,
  );
  if (!section) throw new Error(`The body has no question Q${number}`);

  const question = parseQuestion(lines, heads, section, number, questionHeading(section.title)!.title);
  const cr = prose.includes('\r\n') ? '\r' : '';
  const content = answerLines(question, input).map((line) => line + cr);
  const part = sectionsAt(heads, section.start + 1, section.end, 3).find(
    (candidate) => partOf(candidate.title) === 'answer',
  );

  let from: number;
  let to: number;
  let replacement: string[];
  if (part) {
    from = part.start + 1;
    to = contentEnd(lines, from, part.end);
    replacement = content.length ? ['' + cr, ...content] : [];
  } else {
    from = contentEnd(lines, section.start + 1, section.end);
    to = from;
    replacement = ['' + cr, `### ${QUESTION_PART_HEADINGS.answer}` + cr, ...(content.length ? ['' + cr, ...content] : [])];
  }
  // A heading straight after the section needs a blank line before it.
  const next = lines[to];
  if (next !== undefined && next.trim()) replacement.push('' + cr);
  lines.splice(from, to - from, ...replacement);
  return lines.join('\n') + rest;
}
