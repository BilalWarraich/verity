import { tokenize } from "../retrieval/tokenize.js";

export interface Turn {
  question: string;
  /** The question as it was searched, after follow-up rewriting. */
  standalone: string;
  answer: string;
}

const FOLLOW_UP =
  /^(what|how) about\b|^(and|also|what if|then)\b|\b(it|that|this|those|these|they|them|there)\b/i;
/** Separates what a rewritten follow-up asks from the context carried into it. */
export const CONTEXT_MARKER = ", regarding ";
const FILLER = new Set(["what", "how", "when", "where", "why", "who", "which", "regarding"]);

/** A one-word or pronoun-led question only makes sense next to the one before it. */
export function isFollowUp(question: string): boolean {
  return FOLLOW_UP.test(question.trim()) || tokenize(question).length <= 1;
}

/**
 * Turn a follow-up into a question that stands on its own, by carrying over the content
 * words of the previous (already standalone) question that the follow-up doesn't repeat.
 *
 *   "Can I deploy on Friday afternoon?" + "What about staging?"
 *   -> "What about staging, regarding deploy Friday afternoon?"
 *
 * Deterministic and cheap, so it works with every model and can be tested. It only looks
 * one turn back, and it can carry words that don't belong; the README lists that limit.
 */
export function rewriteFollowUp(question: string, history: Turn[], maxCarry = 6): string {
  const previous = history.at(-1);
  if (!previous || !isFollowUp(question)) return question;
  const have = new Set(tokenize(question));
  const carried: string[] = [];
  const seen = new Set<string>();
  for (const raw of previous.standalone.split(/[^A-Za-z0-9_'-]+/)) {
    const [stemmed] = tokenize(raw);
    if (!stemmed || have.has(stemmed) || seen.has(stemmed) || FILLER.has(raw.toLowerCase()))
      continue;
    seen.add(stemmed);
    carried.push(raw);
    if (carried.length >= maxCarry) break;
  }
  if (carried.length === 0) return question;
  return `${question.trim().replace(/[?.!\s]+$/, "")}${CONTEXT_MARKER}${carried.join(" ")}?`;
}

/**
 * Recent turns per session, in memory. Sessions expire after `ttlMs` of inactivity and
 * the oldest session is dropped past `maxSessions`, so memory use stays bounded.
 */
export class ConversationStore {
  private readonly sessions = new Map<string, { turns: Turn[]; touched: number }>();

  constructor(
    private readonly options: {
      maxTurns?: number;
      ttlMs?: number;
      maxSessions?: number;
      now?: () => number;
    } = {},
  ) {}

  private now() {
    return (this.options.now ?? Date.now)();
  }

  history(sessionId: string): Turn[] {
    const s = this.sessions.get(sessionId);
    if (!s) return [];
    if (this.now() - s.touched > (this.options.ttlMs ?? 30 * 60_000)) {
      this.sessions.delete(sessionId);
      return [];
    }
    return [...s.turns];
  }

  append(sessionId: string, turn: Turn): void {
    const turns = [...this.history(sessionId), turn].slice(-(this.options.maxTurns ?? 5));
    this.sessions.delete(sessionId); // re-insert so Map order is least recently used first
    this.sessions.set(sessionId, { turns, touched: this.now() });
    const max = this.options.maxSessions ?? 1000;
    while (this.sessions.size > max) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
  }

  get size(): number {
    return this.sessions.size;
  }
}
