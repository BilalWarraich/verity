import { chunkMarkdown } from "../src/ingest/chunker.js";
import { KnowledgeBase } from "../src/retrieval/knowledge-base.js";

export const FIXTURE = `# Redis Runbook

Intro text about the cache cluster.

## Failover

Sentinel promotes a replica automatically when the primary is unreachable for 10 seconds.

To force a failover manually, run \`redis-cli -p 26379 SENTINEL failover cache\`.

## Eviction

The eviction policy is volatile-lru, so only keys with a TTL are evicted.
`;

export const FIXTURE_2 = `# Deploys

## Rolling back

To roll back a service, run argocd app rollback with the previous revision.
`;

export const fixtureKb = () =>
  new KnowledgeBase([
    ...chunkMarkdown("redis.md", FIXTURE),
    ...chunkMarkdown("deploys.md", FIXTURE_2),
  ]);
