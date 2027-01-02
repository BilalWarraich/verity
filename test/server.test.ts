import { describe, expect, it } from "vitest";
import { OfflineModel } from "../src/llm/offline.js";
import { buildApp } from "../src/server/app.js";
import { fixtureKb } from "./helpers.js";

const app = () => buildApp({ kb: fixtureKb(), model: new OfflineModel() });

describe("HTTP API", () => {
  it("reports health", async () => {
    const res = await app().inject({ method: "GET", url: "/healthz" });
    expect(res.json()).toMatchObject({ status: "ok", documents: 2, model: "offline-extractive" });
  });

  it("validates the request body", async () => {
    const res = await app().inject({ method: "POST", url: "/v1/ask", payload: { question: "" } });
    expect(res.statusCode).toBe(400);
  });

  it("answers with citations and leaves the trace out unless asked", async () => {
    const res = await app().inject({
      method: "POST",
      url: "/v1/ask",
      payload: { question: "What is the eviction policy?" },
    });
    const body = res.json();
    expect(res.statusCode).toBe(200);
    expect(body.answer).toContain("volatile-lru");
    expect(body.citations[0]).toMatchObject({ docPath: "redis.md", section: ["Eviction"] });
    expect(body.trace).toBeUndefined();
  });

  it("streams agent steps as server-sent events", async () => {
    const res = await app().inject({
      method: "POST",
      url: "/v1/ask/stream",
      payload: { question: "What is the eviction policy?" },
    });
    expect(res.headers["content-type"]).toBe("text/event-stream");
    const events = [...res.body.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
    expect(events).toEqual([
      "model_call",
      "tool_call",
      "tool_result",
      "model_call",
      "verification",
      "done",
      "result",
    ]);
  });

  it("lists documents", async () => {
    const res = await app().inject({ method: "GET", url: "/v1/documents" });
    expect(res.json().documents.map((d: { path: string }) => d.path)).toEqual([
      "redis.md",
      "deploys.md",
    ]);
  });
});

describe("HTTP API sessions", () => {
  const post = (a: ReturnType<typeof app>, payload: object) =>
    a.inject({ method: "POST", url: "/v1/ask", payload });

  it("rewrites a follow-up using the same session's previous question", async () => {
    const a = app();
    await post(a, { question: "How does the Redis cache fail over?", sessionId: "s1" });
    const res = await post(a, { question: "What about the eviction policy?", sessionId: "s1" });
    const body = res.json();
    expect(body.sessionId).toBe("s1");
    expect(body.standaloneQuestion).toMatch(/regarding/);
    expect(body.answer).toContain("volatile-lru");
  });

  it("keeps sessions apart and treats a missing sessionId as a one-off", async () => {
    const a = app();
    await post(a, { question: "How does the Redis cache fail over?", sessionId: "s1" });
    const other = await post(a, { question: "What about the eviction policy?", sessionId: "s2" });
    expect(other.json().standaloneQuestion).toBe("What about the eviction policy?");
    const oneOff = await post(a, { question: "What about the eviction policy?" });
    expect(oneOff.json().sessionId).toBeUndefined();
  });

  it("rejects malformed session ids", async () => {
    const res = await post(app(), { question: "What is the eviction policy?", sessionId: "a b/c" });
    expect(res.statusCode).toBe(400);
  });
});
