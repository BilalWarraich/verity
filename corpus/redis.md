# Redis Runbook

The `cache` Redis cluster stores sessions and rate-limit counters. It runs three nodes with Redis Sentinel for failover. Session data is replicated; rate-limit counters can be lost without customer impact.

## Memory pressure and eviction

The `RedisMemoryHigh` alert fires when used memory exceeds 80 percent of `maxmemory`. The eviction policy is `volatile-lru`, so only keys with a TTL are evicted.

Check the biggest key prefixes with `redis-cli --bigkeys` on a replica, never on the primary during peak traffic. A sudden growth in keys without a TTL is the usual cause; find the deploy that introduced them and roll it back.

## Failover

Sentinel promotes a replica automatically when the primary is unreachable for 10 seconds. Check the current primary with `redis-cli -p 26379 SENTINEL get-master-addr-by-name cache`.

To force a failover manually, run `redis-cli -p 26379 SENTINEL failover cache`. Clients use the Sentinel-aware driver and reconnect on their own within about 15 seconds.

## Cache stampede

If many keys expire at once, the database sees a burst of identical queries. Signs are a Redis hit rate dropping below 70 percent together with a spike in Postgres CPU.

Mitigate by enabling the `cache_jitter` feature flag, which adds up to 20 percent random jitter to TTLs. Do not flush the cache during a stampede; flushing makes it worse.

## Flushing the cache

Flushing is a last resort and needs approval from the incident commander. Flush only the affected prefix with a scan-and-delete script. Running `FLUSHALL` logs every customer out and is never allowed in production.
