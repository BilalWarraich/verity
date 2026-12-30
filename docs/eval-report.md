# Verity eval report

Model: `offline-extractive` · Cases: 40 · Started: 2026-12-30T04:50:39.874Z

**Regression gate: passed**

## Summary

| Metric | Value |
|---|---|
| Pass rate | 77.5% |
| Retrieval recall (answerable) | 100.0% |
| MRR | 0.967 |
| Evidence recall (key facts in retrieved passages) | 97.1% |
| Keyword recall | 74.3% |
| Citation precision | 96.0% |
| Groundedness | 100.0% |
| Correct refusals (unanswerable) | 100.0% |
| False refusals (answerable) | 11.4% |
| Latency p50 / p95 | 1 ms / 5 ms |
| Avg model calls / tool calls | 2.00 / 1.05 |
| Tokens in / out | 36947 / 3377 |

## Retrieval ablation (question as query, no model)

| Retriever | Doc recall@4 | Doc MRR | Evidence recall@4 | Evidence MRR |
|---|---|---|---|---|
| bm25 | 100.0% | 0.986 | 97.1% | 0.924 |
| vector | 98.6% | 0.971 | 95.7% | 0.857 |
| hybrid | 100.0% | 0.957 | 97.1% | 0.871 |
| rerank | 100.0% | 0.967 | 97.1% | 0.905 |

## Failures (9)

### pg-too-many-clients

> Apps are logging too many clients already. Should I raise max_connections?

- missing: max_connections

```text
Symptoms are `FATAL: sorry, too many clients already` in application logs or PgBouncer `cl_waiting` above 50. [c:postgres.md#3]
```

### pg-disk

> What usually fills the Postgres disk?

- missing: WAL

```text
Lag on one replica only usually points to disk or network on that host. [c:postgres.md#1]
The `PostgresDiskAlmostFull` alert fires at 85 percent disk usage. [c:postgres.md#4]
```

### redis-stampede

> The cache hit rate dropped and Postgres CPU spiked. What should I do about the cache stampede?

- missing: cache_jitter

```text
Signs are a Redis hit rate dropping below 70 percent together with a spike in Postgres CPU. [c:redis.md#3]
```

### deploy-canary

> How much traffic does a canary take and for how long?

- refused an answerable question
- missing: 5 percent, 15 minutes

```text
I couldn't find this in the runbooks.
```

### k8s-crashloop

> A pod keeps restarting in CrashLoopBackOff. How do I see why?

- missing: --previous

```text
A pod in CrashLoopBackOff is restarting repeatedly. [c:kubernetes.md#1]
```

### access-duration

> How long does temporary production access last?

- missing: 4 hours

```text
Request temporary production access in the access portal. [c:access.md#1]
Break-glass access lasts 1 hour and every use is reviewed in the incident review. [c:access.md#2]
```

### para-failover-split

> How do I fail over the session cache by hand?

- refused an answerable question
- missing: SENTINEL failover

```text
I couldn't find this in the runbooks.
```

### para-rollingback

> Steps for rollingback a bad release in argo?

- refused an answerable question
- missing: argocd app rollback

```text
I couldn't find this in the runbooks.
```

### para-certs-renewal

> cert renewal keeps failing, what's the usual culprit?

- refused an answerable question
- missing: DNS-01

```text
I couldn't find this in the runbooks.
```

