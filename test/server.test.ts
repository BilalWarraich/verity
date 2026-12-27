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
