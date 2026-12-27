import { z } from "zod";
import type { Citation } from "../agent/loop.js";
import { type ChatModel, textOf } from "../core/types.js";
import type { KnowledgeBase } from "../retrieval/knowledge-base.js";

const Verdict = z.object({
  faithful: z.boolean(),
  unsupported_claims: z.array(z.string()),
  reason: z.string(),
});
export type Verdict = z.infer<typeof Verdict>;

const JUDGE_SYSTEM = `You grade whether an answer is fully supported by the quoted passages.
Judge only support, not style. A claim is unsupported if the passages do not state it or clearly imply it.
Reply with JSON only, no prose: {"faithful": boolean, "unsupported_claims": string[], "reason": string}`;

/**
 * LLM-as-judge for faithfulness. Catches what the lexical verifier can't (paraphrase,
 * wrong numbers that share vocabulary). Opt-in with `verity eval --judge` because it
 * needs a real model; CI keeps to the deterministic metrics.
 */
export async function judgeFaithfulness(
  model: ChatModel,
  kb: KnowledgeBase,
  question: string,
  answer: string,
  citations: Citation[],
): Promise<Verdict> {
  const passages = citations
    .map((c) => kb.get(c.id))
    .filter((c) => c !== undefined)
    .map((c) => `[c:${c.id}]\n${c.text}`)
    .join("\n\n");
  const response = await model.complete({
    system: JUDGE_SYSTEM,
    tools: [],
    maxTokens: 2048,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `<question>${question}</question>\n<passages>\n${passages || "(none)"}\n</passages>\n<answer>${answer}</answer>`,
          },
        ],
      },
    ],
  });
  const raw = textOf(response.content);
  const json = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
  let value: unknown = null;
  try {
    value = json ? JSON.parse(json) : null;
  } catch {
    // fall through to the schema error below
  }
  const parsed = Verdict.safeParse(value);
  if (!parsed.success) throw new Error(`Judge returned unparseable output: ${raw.slice(0, 200)}`);
  return parsed.data;
}
