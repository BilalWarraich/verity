import { describe, expect, it } from "vitest";
import {
  ConversationStore,
  isFollowUp,
  rewriteFollowUp,
  type Turn,
} from "../src/agent/conversation.js";
import { runAgent } from "../src/agent/loop.js";
import { OfflineModel } from "../src/llm/offline.js";
import { ScriptedModel, say } from "../src/llm/scripted.js";
import { fixtureKb } from "./helpers.js";

const turn = (question: string, answer = "an answer"): Turn => ({
  question,
  standalone: question,
  answer,
});

describe("isFollowUp", () => {
  it("spots questions that lean on the previous one", () => {
    expect(isFollowUp("What about staging?")).toBe(true);
    expect(isFollowUp("And for the analytics cluster?")).toBe(true);
    expect(isFollowUp("How long does it last?")).toBe(true);
    expect(isFollowUp("Staging?")).toBe(true);
    expect(isFollowUp("How do I force a Redis failover?")).toBe(false);
  });
});

describe("rewriteFollowUp", () => {
  it("carries over the previous question's content words", () => {
    expect(
      rewriteFollowUp("What about staging?", [turn("Can I deploy on Friday afternoon?")]),
    ).toBe("What about staging, regarding deploy Friday afternoon?");
  });

  it("doesn't repeat words the follow-up already has", () => {
    expect(
      rewriteFollowUp("And how long does the access last?", [
        turn("How do I get break-glass access?"),
      ]),
    ).toBe("And how long does the access last, regarding break-glass?");
  });

  it("leaves standalone questions and first questions alone", () => {
    expect(rewriteFollowUp("How do I drain a node?", [turn("Can I deploy on Friday?")])).toBe(
      "How do I drain a node?",
    );
    expect(rewriteFollowUp("What about staging?", [])).toBe("What about staging?");
  });

  it("only looks one turn back, using that turn's rewritten form", () => {
    const history = [
      turn("Can I deploy on Friday?"),
      {
        ...turn("What about staging?"),
        standalone: "What about staging, regarding deploy Friday?",
      },
    ];
    expect(rewriteFollowUp("And weekends?", history)).toBe(
      "And weekends, regarding staging deploy Friday?",
    );
  });
});

describe("ConversationStore", () => {
  it("keeps the last maxTurns turns per session", () => {
    const store = new ConversationStore({ maxTurns: 2 });
    for (const q of ["one", "two", "three"]) store.append("s", turn(q));
    expect(store.history("s").map((t) => t.question)).toEqual(["two", "three"]);
    expect(store.history("other")).toEqual([]);
  });

  it("expires idle sessions", () => {
    let now = 0;
    const store = new ConversationStore({ ttlMs: 1000, now: () => now });
    store.append("s", turn("one"));
    now = 999;
    expect(store.history("s")).toHaveLength(1);
    now = 2500;
    expect(store.history("s")).toEqual([]);
  });

  it("drops the least recently used session past maxSessions", () => {
    const store = new ConversationStore({ maxSessions: 2 });
    store.append("a", turn("1"));
    store.append("b", turn("2"));
    store.append("a", turn("3"));
    store.append("c", turn("4"));
    expect(store.size).toBe(2);
    expect(store.history("b")).toEqual([]);
    expect(store.history("a")).toHaveLength(2);
  });
});

describe("runAgent with history", () => {
  it("sends earlier turns as text and searches the rewritten question", async () => {
    const model = new ScriptedModel([say("I couldn't find this in the runbooks.")]);
    const r = await runAgent({
      question: "What about eviction?",
      history: [turn("How does the Redis cache fail over?", "Sentinel promotes a replica.")],
      model,
      kb: fixtureKb(),
    });
    const messages = model.requests[0]?.messages ?? [];
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(r.standaloneQuestion).toBe("What about eviction, regarding Redis cache fail over?");
    const last = messages[2]?.content[0];
    expect(last?.type === "text" && last.text).toBe(r.standaloneQuestion);
  });

  it("lets the offline model answer a follow-up from fresh evidence", async () => {
    const r = await runAgent({
      question: "What about the eviction policy?",
      history: [
        turn("How does the Redis cache fail over?", "Sentinel promotes a replica. [c:redis.md#1]"),
      ],
      model: new OfflineModel(),
      kb: fixtureKb(),
    });
    expect(r.answer).toContain("volatile-lru");
    expect(r.verification.passed).toBe(true);
  });
});
