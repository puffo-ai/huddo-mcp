import { MENTION_OR_ALL_RE } from "../shared/text/mention";
import { findAppLinks } from "./app-links";
import { TRAILING_PUNCT, URL_RE } from "./url-stop";

/** At most this many key lines show on one message; with more, none show. */
export const MAX_KEY_LINES = 3;
/** The kept key lines may cover at most this share of the text (keyLineLength), measured after every other drop. */
export const MAX_KEY_SHARE = 0.25;
/** A text shorter than this (keyLineLength) gets no key lines. */
export const MIN_KEY_TEXT_CHARS = 200;
/** A body field with more entries than this is ignored, so a crafted message costs little to check. */
export const MAX_KEY_LINES_READ = 10;
/** A topic counts at most this many (keyLineLength): a few words. */
export const MAX_TOPIC_CHARS = 40;

/**
 * The code points below U+10000 that count 2 toward the key-line limits: Hangul jamo; CJK radicals, punctuation, kana,
 * bopomofo and ideographs; Hangul syllables; compatibility ideographs and forms; full-width forms such as "，" and "：".
 * A Chinese text says as much in about half the characters of an English one, so it needs key lines as early.
 */
export const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x11ff],
  [0x2e80, 0x9fff],
  [0xa960, 0xa97f],
  [0xac00, 0xd7ff],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
];

/**
 * The length that the key-line limits count: 2 for a code point in WIDE_RANGES or past U+FFFF (emoji, rare
 * ideographs: 2 UTF-16 units, as before), else 1. The MCP server counts the same (`key_lines::length`).
 */
export function keyLineLength(text: string): number {
  let length = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    length += code > 0xffff || inRanges(code, WIDE_RANGES) ? 2 : 1;
  }
  return length;
}

const inRanges = (code: number, ranges: readonly (readonly [number, number])[]) => ranges.some(([from, to]) => code >= from && code <= to);

export type KeyLineDrop = "short-text" | "empty" | "line-break" | "duplicate" | "not-in-text" | "splits" | "overlaps" | "too-many" | "too-long";

export interface KeyLineCheck {
  kept: string[];
  dropped: { line: string; reason: KeyLineDrop }[];
}

// @story-line web.chat.key-lines-read
/** The raw `key_lines` of a message body: an array of up to MAX_KEY_LINES_READ strings, or nothing. */
export function keyLinesOf(content: unknown): string[] {
  const raw = (content as { key_lines?: unknown } | null)?.key_lines;
  if (!Array.isArray(raw) || raw.length > MAX_KEY_LINES_READ || raw.some((line) => typeof line !== "string")) return [];
  return raw as string[];
}

type Span = [start: number, end: number];

const CODE_RE = /```[\s\S]*?(?:```|$)|`[^`\n]+`/g;

/** The parts of a text a mark must not cut: mentions, web addresses, `app:` links and code. */
function wholeSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(new RegExp(MENTION_OR_ALL_RE.source, "gi"))) {
    const start = m.index + m[1].length;
    spans.push([start, start + 1 + m[2].length]);
  }
  for (const m of text.matchAll(new RegExp(URL_RE.source, "gi"))) spans.push([m.index, m.index + m[0].replace(TRAILING_PUNCT, "").length]);
  for (const link of findAppLinks(text)) spans.push([link.start, link.end]);
  for (const m of text.matchAll(CODE_RE)) spans.push([m.index, m.index + m[0].length]);
  return spans;
}

const cuts = ([start, end]: Span, [s, e]: Span) => s < end && e > start && (s < start || e > end);
const overlaps = ([start, end]: Span, [s, e]: Span) => s < end && e > start;

/**
 * Which key lines a message shows. A line marks its first verbatim occurrence in the text; it is dropped if it is
 * empty, spans a line break, repeated, missing, cuts a mention, web address, `app:` link or code span, or overlaps an
 * earlier line. Then, if more than MAX_KEY_LINES are left or they cover more than MAX_KEY_SHARE of the text, none show.
 */
export function checkKeyLines(text: string, lines: readonly string[]): KeyLineCheck {
  const dropped: KeyLineCheck["dropped"] = [];
  if (!lines.length) return { kept: [], dropped };
  const length = keyLineLength(text);
  if (length < MIN_KEY_TEXT_CHARS) return { kept: [], dropped: lines.map((line) => ({ line, reason: "short-text" })) };
  const spans = wholeSpans(text);
  const kept: string[] = [];
  const taken: Span[] = [];
  for (const line of lines) {
    const at = line.trim() ? text.indexOf(line) : -1;
    const span: Span = [at, at + line.length];
    const reason: KeyLineDrop | null = !line.trim()
      ? "empty"
      : line.includes("\n")
        ? "line-break"
        : kept.includes(line) || dropped.some((d) => d.line === line)
          ? "duplicate"
          : at < 0
            ? "not-in-text"
            : spans.some((s) => cuts(span, s))
              ? "splits"
              : taken.some((t) => overlaps(span, t))
                ? "overlaps"
                : null;
    if (reason) dropped.push({ line, reason });
    else {
      kept.push(line);
      taken.push(span);
    }
  }
  const covered = kept.reduce((sum, line) => sum + keyLineLength(line), 0);
  const all: KeyLineDrop | null = kept.length > MAX_KEY_LINES ? "too-many" : covered > MAX_KEY_SHARE * length ? "too-long" : null;
  if (!all) return { kept, dropped };
  return { kept: [], dropped: [...dropped, ...kept.map((line) => ({ line, reason: all }))] };
}

/**
 * How a sender names key lines, the opt-out and the topic: `--key-line` / `--no-key-lines` / `--topic`, or
 * `key_lines` / `key_lines: []` / `topic`.
 */
export interface KeyLineNames {
  lines: string;
  none: string;
  topic: string;
}

/** What a sender is told about a dropped key line, after the send or in a refusal. */
export const KEY_LINE_DROP_WHY: Record<KeyLineDrop, string> = {
  "short-text": `the text is under ${MIN_KEY_TEXT_CHARS} characters (${MIN_KEY_TEXT_CHARS / 2} in Chinese, Japanese or Korean)`,
  empty: "empty",
  "line-break": "spans a line break",
  duplicate: "given twice",
  "not-in-text": "not word for word in the text",
  splits: "cuts a mention, link or code",
  overlaps: "overlaps an earlier key line",
  "too-many": `more than ${MAX_KEY_LINES} key lines`,
  "too-long": `key lines over ${MAX_KEY_SHARE * 100}% of the text: mark a short phrase or one sentence, not a whole line`,
};

/** `"line" (why); …`, each line cut to 60 characters. The caller makes it safe to print. */
export const droppedKeyLines = (dropped: KeyLineCheck["dropped"]): string =>
  dropped.map((d) => `"${d.line.slice(0, 60)}" (${KEY_LINE_DROP_WHY[d.reason]})`).join("; ");

/** What a sender is asked to give as a topic. */
const TOPIC_ASK = `a few words copied word for word from the text that say what it is about, at most ${MAX_TOPIC_CHARS} characters (${MAX_TOPIC_CHARS / 2} in Chinese, Japanese or Korean)`;

/**
 * Why a text of MIN_KEY_TEXT_CHARS or more is not sent: its key lines are absent (`undefined`), or given and every one
 * is dropped; or its topic is absent or can't show. Agents skipped the reminder after the send, then marked whole
 * lines that all dropped, and both times people in Boss mode got a long message to read whole. An empty list opts out
 * of both.
 */
export function keyLinesRefusal(text: string, lines: readonly string[] | undefined, names: KeyLineNames, topic?: string): string | null {
  const length = keyLineLength(text);
  if (length < MIN_KEY_TEXT_CHARS || lines?.length === 0) return null;
  const check = lines ? checkKeyLines(text, lines) : null;
  const counts = `the text counts ${length} characters (@mentions included; a Chinese, Japanese or Korean character counts 2)`;
  if (!check?.kept.length) {
    const why = check ? `, and none of the key lines given can show: ${droppedKeyLines(check.dropped)}.` : ".";
    return (
      `not sent: ${counts}, and ${MIN_KEY_TEXT_CHARS} or more needs key lines and a topic${why} ` +
      `Send it again with 1 or 2 ${names.lines}, each a short phrase copied word for word from the text, and one ${names.topic}, ${TOPIC_ASK}; ` +
      `or with ${names.none} to send it without either.`
    );
  }
  const drop = topic === undefined ? null : topicDrop(text, topic);
  if (topic !== undefined && !drop) return null;
  const why = drop ? `, and the topic given can't show: ${droppedTopic(topic!, drop)}.` : ".";
  return `not sent: ${counts}, and ${MIN_KEY_TEXT_CHARS} or more needs a topic as well as key lines${why} Send it again with one ${names.topic}, ${TOPIC_ASK}.`;
}

/** The key lines of a message body that its text shows, checked again on every read: the field is never trusted. */
export const shownKeyLines = (text: string, content: unknown): string[] => checkKeyLines(text, keyLinesOf(content)).kept;

export type TopicDrop = "short-text" | "empty" | "line-break" | "padded" | "too-long" | "not-in-text" | "inside-word" | "splits";

// @story-line web.chat.topic-read
/** The raw `topic` of a message body: a string, or nothing. */
export function topicOf(content: unknown): string | undefined {
  const raw = (content as { topic?: unknown } | null)?.topic;
  return typeof raw === "string" ? raw : undefined;
}

/**
 * Scripts past WIDE_RANGES that put no spaces between words: Thai, Lao, Myanmar and Khmer. A letter of theirs next to
 * a topic doesn't make the topic part of a longer word, as a Chinese one doesn't.
 */
const UNSPACED_RANGES: readonly (readonly [number, number])[] = [
  [0x0e00, 0x0eff],
  [0x1000, 0x109f],
  [0x1780, 0x17ff],
];

/** The same set as Rust's `is_alphanumeric() || == '_'`, so the MCP server finds the same word edges. */
const WORD_CHAR_RE = /^[\p{Alphabetic}\p{N}_]$/u;

/** A letter, digit or `_` of a script that spaces its words. An apostrophe or a hyphen is an edge. */
function wordChar(char: string | undefined): boolean {
  if (!char) return false;
  const code = char.codePointAt(0)!;
  return code <= 0xffff && !inRanges(code, WIDE_RANGES) && !inRanges(code, UNSPACED_RANGES) && WORD_CHAR_RE.test(char);
}

/** Whether `text[start, end)` begins or ends inside a longer word, such as "cat" in "category". */
function insideWord(text: string, start: number, end: number): boolean {
  const before = start > 0 ? String.fromCodePoint(text.codePointAt(start - 1)!) : undefined;
  const first = String.fromCodePoint(text.codePointAt(start)!);
  const last = [...text.slice(start, end)].at(-1);
  const after = end < text.length ? String.fromCodePoint(text.codePointAt(end)!) : undefined;
  return (wordChar(before) && wordChar(first)) || (wordChar(last) && wordChar(after));
}

/**
 * Why a message's topic can't show, or null when it can. Like a key line it marks its first verbatim occurrence and
 * never cuts a mention, link or code; it is also a few words at most, and that occurrence is not inside a longer word.
 */
export function topicDrop(text: string, topic: string): TopicDrop | null {
  if (keyLineLength(text) < MIN_KEY_TEXT_CHARS) return "short-text";
  if (!topic.trim()) return "empty";
  // A lone carriage return breaks the line too, and the topic's mark would draw it as a space (huddo.css). A browser
  // breaks at U+2028 and U+2029 whatever the white-space.
  if (/[\r\n\u2028\u2029]/.test(topic)) return "line-break";
  // Its mark would underline the space past its letters. The CLI and the MCP server trim; other senders may not.
  if (topic !== topic.trim()) return "padded";
  // A topic is never shorter in UTF-16 units than it counts, so a crafted long one is refused before any search.
  if (topic.length > MAX_TOPIC_CHARS || keyLineLength(topic) > MAX_TOPIC_CHARS) return "too-long";
  const at = text.indexOf(topic);
  if (at < 0) return "not-in-text";
  const end = at + topic.length;
  if (insideWord(text, at, end)) return "inside-word";
  if (wholeSpans(text).some((s) => cuts([at, end], s))) return "splits";
  return null;
}

/** What a sender is told about a dropped topic, after the send or in a refusal. */
export const TOPIC_DROP_WHY: Record<TopicDrop, string> = {
  "short-text": KEY_LINE_DROP_WHY["short-text"],
  empty: KEY_LINE_DROP_WHY.empty,
  "line-break": KEY_LINE_DROP_WHY["line-break"],
  padded: "starts or ends with a space",
  "too-long": `over ${MAX_TOPIC_CHARS} characters (${MAX_TOPIC_CHARS / 2} in Chinese, Japanese or Korean)`,
  "not-in-text": KEY_LINE_DROP_WHY["not-in-text"],
  "inside-word": "its first place in the text is inside a longer word: pick a longer phrase",
  splits: KEY_LINE_DROP_WHY.splits,
};

/** `"topic" (why)`, cut to 60 characters like a dropped key line. The caller makes it safe to print. */
export const droppedTopic = (topic: string, reason: TopicDrop): string => `"${topic.slice(0, 60)}" (${TOPIC_DROP_WHY[reason]})`;

/** The topic of a message body that its text shows, checked again on every read: the field is never trusted. */
export function shownTopic(text: string, content: unknown): string | undefined {
  const topic = topicOf(content);
  return topic !== undefined && !topicDrop(text, topic) ? topic : undefined;
}

/** A message's key lines and topic, under their names on the wire. */
export interface MessageMarks {
  key_lines: string[];
  topic?: string;
}

/** The key lines and topic of `marks` that `text` shows, by the same checks as a send. */
export function shownMarks(text: string, marks: MessageMarks): MessageMarks {
  const topic = shownTopic(text, marks);
  return { key_lines: shownKeyLines(text, marks), ...(topic !== undefined ? { topic } : {}) };
}
