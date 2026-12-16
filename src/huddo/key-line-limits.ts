/** At most this many key lines show on one message; with more, none show. */
export const MAX_KEY_LINES = 3;
/** The kept key lines may cover at most this share of the text (keyLineLength), measured after every other drop. */
export const MAX_KEY_SHARE = 0.25;
/** A text shorter than this (keyLineLength) gets no key lines. */
export const MIN_KEY_TEXT_CHARS = 200;
/** A topic counts at most this many (keyLineLength): a few words. */
export const MAX_TOPIC_CHARS = 40;
