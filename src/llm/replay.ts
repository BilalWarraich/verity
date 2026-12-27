import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatModel, ChatRequest, ChatResponse } from "../core/types.js";

export type ReplayMode = "record" | "replay" | "auto";

/** JSON with sorted keys, so semantically equal requests hash the same. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Record/replay ("cassette") wrapper around any ChatModel.
 *
 * - record: always call the inner model and save the exchange.
 * - replay: never call it; a missing cassette is an error (this is what CI uses).
 * - auto:   replay when a cassette exists, otherwise call and record.
 *
 * Cassettes are keyed by a hash of the model name and the full request, so any change
 * to the prompt, tools or history is a cache miss rather than a silently stale answer.
 */
export class ReplayModel implements ChatModel {
  readonly name: string;

  constructor(
    private readonly inner: ChatModel | null,
    private readonly dir: string,
    private readonly mode: ReplayMode = "auto",
    name?: string,
  ) {
    this.name = name ?? inner?.name ?? "replay";
  }

  key(request: ChatRequest): string {
    return createHash("sha256")
      .update(stableStringify({ model: this.name, request }))
      .digest("hex")
      .slice(0, 24);
  }

  async complete(request: ChatRequest): Promise<ChatResponse> {
    const file = join(this.dir, `${this.key(request)}.json`);
    if (this.mode !== "record") {
      const cached = await readFile(file, "utf8").catch(() => null);
      if (cached) return (JSON.parse(cached) as { response: ChatResponse }).response;
      if (this.mode === "replay" || !this.inner) {
        throw new Error(
          `No cassette for this request (${file}). Re-record with VERITY_REPLAY=record and a real provider.`,
        );
      }
    }
    if (!this.inner) throw new Error("ReplayModel in record mode needs an inner model");
    const response = await this.inner.complete(request);
    await mkdir(this.dir, { recursive: true });
    await writeFile(file, `${JSON.stringify({ request, response }, null, 2)}\n`);
    return response;
  }
}
