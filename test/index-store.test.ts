import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
    const ids = async (r: typeof first) =>
      (await r.kb.search("eviction policy", 2)).map((h) => h.chunk.id);
    expect(await ids(second)).toEqual(await ids(first));
  });

  it("updates the index when the corpus changes", async () => {
    const { dir, index } = await tempCorpus();
    await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    await writeFile(
      join(dir, "kafka.md"),
      "# Kafka\n\n## Offsets\n\nReset offsets with the admin tool.",
    );
    const reopened = await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    expect(reopened.status).toBe("updated");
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

describe("incremental re-indexing", () => {
  it("re-indexes only added, edited and deleted documents", async () => {
    const { dir, index } = await tempCorpus();
    const first = await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    const redisBefore = first.snapshot.docs.find((d) => d.path === "redis.md");

    await writeFile(
      join(dir, "deploys.md"),
      `${FIXTURE_2}\n## Freeze\n\nNo deploys on weekends.\n`,
    );
    await writeFile(
      join(dir, "kafka.md"),
      "# Kafka\n\n## Offsets\n\nReset offsets with the admin tool.\n",
    );
    const second = await openKnowledgeBase({ corpusDir: dir, indexPath: index });

    expect(second.status).toBe("updated");
    expect(second.stats).toEqual({ reused: 1, changed: 1, added: 1, removed: 0 });
    // The unchanged document is reused as is: same ids, same vectors.
    expect(second.snapshot.docs.find((d) => d.path === "redis.md")).toEqual(redisBefore);
    expect((await second.kb.search("weekends freeze", 1))[0]?.chunk.docPath).toBe("deploys.md");
    expect((await second.kb.search("kafka offsets", 1))[0]?.chunk.docPath).toBe("kafka.md");

    await rm(join(dir, "kafka.md"));
    const third = await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    expect(third.stats).toEqual({ reused: 2, changed: 0, added: 0, removed: 1 });
    expect(third.kb.docCount).toBe(2);
    expect(third.kb.chunks.some((c) => c.docPath === "kafka.md")).toBe(false);
  });

  it("reports a fully current snapshot as loaded", async () => {
    const { dir, index } = await tempCorpus();
    await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    const again = await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    expect(again.status).toBe("loaded");
    expect(again.stats).toEqual({ reused: 2, changed: 0, added: 0, removed: 0 });
  });

  it("re-indexes the same as a fresh build", async () => {
    const { dir, index } = await tempCorpus();
    await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    await writeFile(join(dir, "redis.md"), FIXTURE.replace("10 seconds", "20 seconds"));
    const incremental = await openKnowledgeBase({ corpusDir: dir, indexPath: index });
    const fresh = await openKnowledgeBase({ corpusDir: dir });
    expect(incremental.kb.chunks).toEqual(fresh.kb.chunks);
    expect(incremental.kb.vectors).toEqual(fresh.kb.vectors);
  });
});
