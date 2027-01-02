import { CONTEXT_MARKER } from "../agent/conversation.js";
import type {
  ChatModel,
  ChatRequest,
  ChatResponse,
  ContentBlock,
  Message,
  TextBlock,
  ToolResultBlock,
} from "../core/types.js";
import { CORRECTION_PREFIX, REFUSAL_TEXT, splitSentences } from "../grounding/verify.js";
import { tokenize } from "../retrieval/tokenize.js";

interface Passage {
  id: string;
  /** "Doc title > Section", used as context when scoring sentences. */
  heading: string;
  text: string;
}

export interface OfflineModelOptions {
  /** Share of a sub-question's terms a sentence must contain to be quoted. */
  minOverlap?: number;
  /** Sentences quoted per sub-question. */
  sentencesPerQuery?: number;
}

/**
 * A deterministic, extractive stand-in for an LLM. It is not clever, and it doesn't
 * pretend to be: it plans one search_docs call per sub-question (in parallel), then
 * answers by quoting the best-matching sentences from what came back, with citations,
 * or refuses when nothing matches well enough.
 *
 * Why it exists: it drives the real agent loop, tool execution, verification and eval
 * harness end to end with no API key and no network, so `npm test` and the CI eval gate
 * measure the retrieval and grounding pipeline on every push. Swap in a real model with
 * VERITY_PROVIDER=anthropic to measure answer quality.
 */
export class OfflineModel implements ChatModel {
  readonly name = "offline-extractive";
  private readonly minOverlap: number;
  private readonly perQuery: number;

  constructor(options: OfflineModelOptions = {}) {
    this.minOverlap = options.minOverlap ?? 0.5;
    this.perQuery = options.sentencesPerQuery ?? 2;
  }

  async complete(request: ChatRequest): Promise<ChatResponse> {
    // The current question is the last user text that isn't a verifier correction.
    const lastQuestion = request.messages.findLastIndex(
      (m) => m.role === "user" && userText(m) !== "" && !userText(m).startsWith(CORRECTION_PREFIX),
    );
    const question = userText(request.messages[lastQuestion]);
    const subQueries = splitQuestion(question);
    const results = request.messages
      .slice(lastQuestion + 1)
      .flatMap((m) =>
        m.content.filter((b): b is ToolResultBlock => b.type === "tool_result" && !b.isError),
      );

    if (results.length === 0) {
      const content: ContentBlock[] = subQueries.map((query, i) => ({
        type: "tool_use",
        id: `toolu_offline_${i}`,
        name: "search_docs",
        input: { query },
      }));
      return this.respond(request, content, "tool_use");
    }

    const passages = results.flatMap((r) => parsePassages(r.content));
    const lines: string[] = [];
    const used = new Set<string>();
    for (const query of subQueries) {
      // A rewritten follow-up is searched with its carried context, but the answer should
      // match what was actually asked, so sentences are picked against the part before it.
      const focus = query.split(CONTEXT_MARKER)[0] ?? query;
      for (const pick of this.bestSentences(tokenize(focus).length ? focus : query, passages)) {
        if (used.has(pick.sentence)) continue;
        used.add(pick.sentence);
        lines.push(`${pick.sentence} [c:${pick.id}]`);
      }
    }
    const text = lines.length ? lines.join("\n") : REFUSAL_TEXT;
    return this.respond(request, [{ type: "text", text }], "end_turn");
  }

  private bestSentences(query: string, passages: Passage[]) {
    const terms = new Set(tokenize(query));
    if (terms.size === 0) return [];
    const scored = passages.flatMap((p) => {
      const context = new Set(tokenize(p.heading));
      return splitSentences(p.text)
        .filter((s) => !s.startsWith("```"))
        .map((sentence) => {
          const words = new Set(tokenize(sentence));
          // A term in the sentence counts fully; one only in the section heading counts half.
          let own = 0;
          let fromHeading = 0;
          for (const t of terms) {
            if (words.has(t)) own++;
            else if (context.has(t)) fromHeading++;
          }
          return { id: p.id, sentence, own, overlap: (own + fromHeading / 2) / terms.size };
        });
    });
    return scored
      .filter((s) => s.own > 0 && s.overlap >= this.minOverlap)
      .sort((a, b) => b.overlap - a.overlap)
      .slice(0, this.perQuery);
  }

  private respond(
    request: ChatRequest,
    content: ContentBlock[],
    stopReason: ChatResponse["stopReason"],
  ): ChatResponse {
    const inputChars = JSON.stringify(request.messages).length + request.system.length;
    return {
      content,
      stopReason,
      usage: {
        inputTokens: Math.ceil(inputChars / 4),
        outputTokens: Math.ceil(JSON.stringify(content).length / 4),
      },
      model: this.name,
    };
  }
}

function userText(message: Message | undefined): string {
  return message?.content.find((b): b is TextBlock => b.type === "text")?.text ?? "";
}

/** "How do I X? And who owns Y?" -> two searches. */
export function splitQuestion(question: string): string[] {
  const parts = question
    .split(/\?\s+|;\s+|\.\s+(?=also\b)|,?\s+and also\s+/i)
    .map((s) =>
      s
        .replace(/^(also|and)\s+/i, "")
        .replace(/\?$/, "")
        .trim(),
    )
    .filter((s) => tokenize(s).length > 0);
  return parts.length ? parts : [question];
}

export function parsePassages(toolOutput: string): Passage[] {
  return toolOutput.split(/\n\n---\n\n/).flatMap((block) => {
    const m = /^\[c:([^\]]+)\]([^\n]*)\n([\s\S]*)$/.exec(block.trim());
    if (!m) return [];
    const heading = (m[2] ?? "").replace(/\(score [\d.]+\)\s*$/, "").trim();
    return [{ id: m[1] as string, heading, text: (m[3] ?? "").trim() }];
  });
}
