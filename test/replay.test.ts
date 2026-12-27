import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChatRequest } from "../src/core/types.js";
import { ReplayModel, stableStringify } from "../src/llm/replay.js";
import { ScriptedModel, say } from "../src/llm/scripted.js";

const req = (text: string): ChatRequest => ({
  system: "s",
  maxTokens: 10,
  tools: [],
  messages: [{ role: "user", content: [{ type: "text", text }] }],
});

describe("stableStringify", () => {
  it("ignores key order and undefined values", () => {
    expect(stableStringify({ b: 1, a: [1, { d: 2, c: 3 }], e: undefined })).toBe(
      stableStringify({ a: [1, { c: 3, d: 2 }], b: 1 }),
    );
  });
});

describe("ReplayModel", () => {
  it("records once, then replays without the inner model", async () => {
    const dir = await mkdtemp(join(tmpdir(), "verity-cassettes-"));
    const inner = new ScriptedModel([say("recorded answer")]);
    const recorder = new ReplayModel(inner, dir, "record");
    expect((await recorder.complete(req("q1"))).content).toEqual([
      { type: "text", text: "recorded answer" },
    ]);
    expect(await readdir(dir)).toHaveLength(1);

    const player = new ReplayModel(null, dir, "replay", inner.name);
    expect((await player.complete(req("q1"))).content).toEqual([
      { type: "text", text: "recorded answer" },
    ]);
  });

  it("fails loudly in replay mode when the request changed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "verity-cassettes-"));
    await expect(new ReplayModel(null, dir, "replay", "m").complete(req("new"))).rejects.toThrow(
      /No cassette/,
    );
  });

  it("auto mode only calls the inner model on a miss", async () => {
    const dir = await mkdtemp(join(tmpdir(), "verity-cassettes-"));
    const inner = new ScriptedModel([say("one")]);
    const auto = new ReplayModel(inner, dir, "auto");
    await auto.complete(req("same"));
    await auto.complete(req("same"));
    expect(inner.requests).toHaveLength(1);
  });

  it("keys cassettes by model name too", () => {
    const a = new ReplayModel(null, "/tmp", "replay", "model-a");
    const b = new ReplayModel(null, "/tmp", "replay", "model-b");
    expect(a.key(req("q"))).not.toBe(b.key(req("q")));
  });
});
