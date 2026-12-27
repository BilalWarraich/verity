import { describe, expect, it } from "vitest";
import { EvidenceLog } from "../src/agent/tools.js";
import {
  correctionPrompt,
  REFUSAL_TEXT,
  splitSentences,
  verifyAnswer,
} from "../src/grounding/verify.js";
import { fixtureKb } from "./helpers.js";

const evidenceFor = (...ids: string[]) => {
  const kb = fixtureKb();
  const log = new EvidenceLog();
  for (const id of ids) {
    const chunk = kb.get(id);
    if (!chunk) throw new Error(`fixture has no ${id}`);
    log.record(chunk);
  }
  return log;
};

describe("splitSentences", () => {
  it("keeps a trailing citation with its sentence", () => {
    expect(splitSentences("First fact here. [c:a#1] Second fact here. [c:b#2]")).toEqual([
      "First fact here. [c:a#1]",
      "Second fact here. [c:b#2]",
    ]);
  });

  it("treats list items as sentences", () => {
    expect(splitSentences("- one thing [c:a#0]\n- another thing [c:a#1]")).toHaveLength(2);
  });
});

describe("verifyAnswer", () => {
  it("passes a sentence that cites a retrieved passage it overlaps with", () => {
    const v = verifyAnswer(
      "Sentinel promotes a replica automatically when the primary is unreachable for 10 seconds. [c:redis.md#1]",
      evidenceFor("redis.md#1"),
    );
    expect(v.passed).toBe(true);
    expect(v.groundedness).toBe(1);
    expect(v.citedIds).toEqual(["redis.md#1"]);
  });

  it("flags citations to passages the agent never retrieved", () => {
    const v = verifyAnswer(
      "The eviction policy is volatile-lru for keys with a TTL. [c:redis.md#2]",
      evidenceFor("redis.md#1"),
    );
    expect(v.passed).toBe(false);
    expect(v.fabricated).toEqual(["redis.md#2"]);
    expect(v.sentences[0]?.status).toBe("fabricated");
  });

  it("flags uncited factual sentences", () => {
    const v = verifyAnswer(
      "Restart the primary node and wait two minutes.",
      evidenceFor("redis.md#1"),
    );
    expect(v.sentences[0]?.status).toBe("uncited");
    expect(v.passed).toBe(false);
  });

  it("flags claims that share few words with the cited passage", () => {
    const v = verifyAnswer(
      "Kafka consumers must be restarted with the reset-offsets tool. [c:redis.md#1]",
      evidenceFor("redis.md#1"),
    );
    expect(v.sentences[0]?.status).toBe("weak");
    expect(v.passed).toBe(false);
  });

  it("accepts a refusal with no citations", () => {
    const v = verifyAnswer(REFUSAL_TEXT, new EvidenceLog());
    expect(v.refused).toBe(true);
    expect(v.passed).toBe(true);
  });

  it("builds a correction prompt that names each problem", () => {
    const v = verifyAnswer(
      "Restart the primary node and wait two minutes.",
      evidenceFor("redis.md#1"),
    );
    expect(correctionPrompt(v)).toContain("has no citation");
  });
});
