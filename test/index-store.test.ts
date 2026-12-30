import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  corpusHash,
  INDEX_VERSION,
  loadSnapshot,
  openKnowledgeBase,
  saveSnapshot,
} from "../src/ingest/index-store.js";
import { HashingEmbedder } from "../src/retrieval/embeddings.js";
import { FIXTURE, FIXTURE_2 } from "./helpers.js";

async function tempCorpus() {
  const dir = await mkdtemp(join(tmpdir(), "verity-corpus-"));
  await writeFile(join(dir, "redis.md"), FIXTURE);
  await writeFile(join(dir, "deploys.md"), FIXTURE_2);
  return { dir, index: join(dir, ".verity", "index.json") };
}

describe("corpusHash", () => {
  it("ignores file order and changes when any content changes", () => {
    const a = [
      { path: "a.md", content: "x" },
      { path: "b.md", content: "y" },
    ];
    expect(corpusHash(a)).toBe(corpusHash([...a].reverse()));
    expect(corpusHash(a)).not.toBe(
      corpusHash([a[0] as { path: string; content: string }, { path: "b.md", content: "z" }]),
    );
  });
});

describe("openKnowledgeBase", () => {
  it("builds and saves an index, then loads it on the next open", async () => {
    const { dir, index } = await tempCorpus();
    const first = await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    expect(first.status).toBe("built");
    const second = await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    expect(second.status).toBe("loaded");
    expect(second.kb.chunks).toEqual(first.kb.chunks);
    expect(second.kb.search("eviction policy", 2).map((h) => h.chunk.id)).toEqual(
      first.kb.search("eviction policy", 2).map((h) => h.chunk.id),
    );
  });

  it("rebuilds when the corpus changes", async () => {
    const { dir, index } = await tempCorpus();
    await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    await writeFile(
      join(dir, "kafka.md"),
      "# Kafka\n\n## Offsets\n\nReset offsets with the admin tool.",
    );
    const reopened = await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    expect(reopened.status).toBe("built");
    expect(reopened.kb.docCount).toBe(3);
  });

  it("rebuilds when the embedder changes", async () => {
    const { dir, index } = await tempCorpus();
    await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    const reopened = await openKnowledgeBase({
      corpusDir: dir,
      indexPath: index,
      embedder: new HashingEmbedder(128),
    });
    expect(reopened.status).toBe("built");
  });

  it("treats a corrupt or older snapshot as missing", async () => {
    const { dir, index } = await tempCorpus();
    const { snapshot } = await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    await saveSnapshot(index, { ...snapshot, version: INDEX_VERSION - 1 });
    expect(await loadSnapshot(index)).toBeNull();
    await writeFile(index, "{not json");
    expect(await loadSnapshot(index)).toBeNull();
    expect((await openKnowledgeBase({ corpusDir: dir, indexPath: index })).status).toBe("built");
  });
});

describe("openKnowledgeBase on a read-only location", () => {
  it("still serves from memory and reports the save error", async () => {
    const { dir } = await tempCorpus();
    const blocker = join(dir, "not-a-dir");
    await writeFile(blocker, "file in the way");
    const r = await openKnowledgeBase({ corpusDir: dir, indexPath: join(blocker, "index.json") });
    expect(r.status).toBe("built");
    expect(r.saveError).toBeTruthy();
    expect(r.kb.chunks.length).toBeGreaterThan(0);
  });
});
