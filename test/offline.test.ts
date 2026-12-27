import { describe, expect, it } from "vitest";
import { runAgent } from "../src/agent/loop.js";
import { REFUSAL_TEXT } from "../src/grounding/verify.js";
import { OfflineModel, parsePassages, splitQuestion } from "../src/llm/offline.js";
import { fixtureKb } from "./helpers.js";

describe("OfflineModel", () => {
  it("splits multi-part questions into separate searches", () => {
    expect(splitQuestion("How do I roll back? And who owns payments?")).toEqual([
      "How do I roll back",
      "who owns payments",
    ]);
    expect(splitQuestion("What is the SLO?")).toEqual(["What is the SLO"]);
  });

  it("parses search_docs output back into passages", () => {
    const [p] = parsePassages("[c:a.md#1] Title > Section (score 0.500)\nBody text.");
    expect(p).toEqual({ id: "a.md#1", heading: "Title > Section", text: "Body text." });
  });

  it("drives the agent to a grounded, cited answer", async () => {
    const r = await runAgent({
      question: "What is the eviction policy?",
      model: new OfflineModel(),
      kb: fixtureKb(),
    });
    expect(r.answer).toContain("volatile-lru");
    expect(r.answer).toContain("[c:redis.md#2]");
    expect(r.verification.passed).toBe(true);
  });

  it("issues parallel searches for multi-part questions", async () => {
    const r = await runAgent({
      question: "What is the eviction policy? And how do I roll back a service?",
      model: new OfflineModel(),
      kb: fixtureKb(),
    });
    expect(r.toolCalls).toBe(2);
    expect(r.trace.filter((e) => e.type === "model_call")).toHaveLength(2);
    expect(r.citations.map((c) => c.docPath).sort()).toEqual(["deploys.md", "redis.md"]);
  });

  it("refuses when nothing in the corpus matches", async () => {
    const r = await runAgent({
      question: "How do I reset a Kafka consumer group offset?",
      model: new OfflineModel(),
      kb: fixtureKb(),
    });
    expect(r.answer).toBe(REFUSAL_TEXT);
    expect(r.verification.refused).toBe(true);
  });
});
