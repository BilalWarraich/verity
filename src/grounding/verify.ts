import type { EvidenceLog } from "../agent/tools.js";
import { tokenize } from "../retrieval/tokenize.js";

export const CITATION_RE = /\[c:([^\]\s]+)\]/g;
export const REFUSAL_TEXT = "I couldn't find this in the runbooks.";
export const CORRECTION_PREFIX = "Your answer failed citation verification:";
const REFUSAL_RE =
  /couldn'?t find (this|that|anything)|not (covered|documented) in the (runbooks|docs)|no (relevant )?information/i;

export interface SentenceCheck {
  text: string;
  citations: string[];
  /** Share of the sentence's content words that appear in the passages it cites (0..1). */
  support: number;
  status: "supported" | "weak" | "uncited" | "fabricated" | "skipped";
}

export interface Verification {
  refused: boolean;
  /** Supported sentences / checkable sentences. 1 for a refusal or an empty answer. */
  groundedness: number;
  passed: boolean;
  citedIds: string[];
  fabricated: string[];
  sentences: SentenceCheck[];
}

export interface VerifyOptions {
  /** Minimum lexical support for a sentence to count as supported. */
  minSupport?: number;
  /** Minimum groundedness for the answer to pass. */
  minGroundedness?: number;
}

export const extractCitations = (text: string): string[] =>
  [...text.matchAll(CITATION_RE)].map((m) => m[1] as string);

export const isRefusal = (text: string): boolean => REFUSAL_RE.test(text);

/** Split into sentences and list items, keeping each citation with the sentence it ends. */
export function splitSentences(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((line) =>
      line
        .replace(/^\s*(?:[-*]|\d+\.)\s+/, "")
        .split(/(?<=[.!?](?:\s*\[c:[^\]]+\])*)\s+(?=[A-Z0-9`])/),
    )
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Check every sentence of an answer against the passages the agent actually retrieved.
 *
 * This is a cheap, deterministic lexical check, not an entailment model: it catches the
 * common failures (citing a passage that was never retrieved, making claims with no
 * citation, citing a passage that shares few words with the claim) and it runs in
 * microseconds, so it can sit on the hot path and drive a self-correction retry.
 * An optional LLM judge (src/eval/judge.ts) covers paraphrase in offline evals.
 */
export function verifyAnswer(
  answer: string,
  evidence: EvidenceLog,
  options: VerifyOptions = {},
): Verification {
  const minSupport = options.minSupport ?? 0.6;
  const minGroundedness = options.minGroundedness ?? 0.8;
  const refused = isRefusal(answer);
  const fabricated = new Set<string>();
  const sentences: SentenceCheck[] = splitSentences(answer).map((text) => {
    const citations = extractCitations(text);
    const words = tokenize(text.replace(CITATION_RE, ""));
    if (words.length < 3 || (refused && citations.length === 0)) {
      return { text, citations, support: 1, status: "skipped" as const };
    }
    if (citations.length === 0) return { text, citations, support: 0, status: "uncited" as const };
    const known = citations.filter((id) => evidence.has(id));
    for (const id of citations) if (!evidence.has(id)) fabricated.add(id);
    if (known.length === 0) return { text, citations, support: 0, status: "fabricated" as const };
    const vocab = new Set(known.flatMap((id) => tokenize(evidence.get(id)?.text ?? "")));
    const support = words.filter((w) => vocab.has(w)).length / words.length;
    return { text, citations, support, status: support >= minSupport ? "supported" : "weak" };
  });

  const checkable = sentences.filter((s) => s.status !== "skipped");
  const supported = checkable.filter((s) => s.status === "supported").length;
  const groundedness = checkable.length ? supported / checkable.length : 1;
  return {
    refused,
    groundedness,
    passed: fabricated.size === 0 && groundedness >= minGroundedness,
    citedIds: [...new Set(sentences.flatMap((s) => s.citations))],
    fabricated: [...fabricated],
    sentences,
  };
}

/** Feedback sent back to the model when verification fails. */
export function correctionPrompt(v: Verification): string {
  const problems = v.sentences
    .filter((s) => s.status === "uncited" || s.status === "weak" || s.status === "fabricated")
    .map((s) => {
      const why =
        s.status === "uncited"
          ? "has no citation"
          : s.status === "fabricated"
            ? `cites ${s.citations.join(", ")}, which you never retrieved`
            : "is not supported by the passages it cites";
      return `- "${s.text}" ${why}`;
    });
  return [
    CORRECTION_PREFIX,
    ...problems,
    "Rewrite the answer. Every factual sentence must end with a [c:id] citation to a passage you retrieved, " +
      "and must be supported by that passage. Search again if you need more evidence. " +
      `If the runbooks do not answer the question, reply exactly: ${REFUSAL_TEXT}`,
  ].join("\n");
}
