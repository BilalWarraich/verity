# PostgreSQL Runbook

The primary database cluster `pg-main` runs PostgreSQL 16 with one primary and two streaming replicas, managed by Patroni. Applications connect through PgBouncer in transaction pooling mode.

## Replication lag

The `PostgresReplicationLagHigh` alert fires when a replica is more than 30 seconds behind the primary for 5 minutes.

First check lag per replica with `patronictl -c /etc/patroni.yml list`. Lag on one replica only usually points to disk or network on that host. Lag on both replicas usually points to a write spike or a long-running transaction on the primary.

Find long-running transactions with `SELECT pid, now() - xact_start AS age, query FROM pg_stat_activity WHERE state <> 'idle' ORDER BY age DESC LIMIT 10;`. Terminate a runaway session with `SELECT pg_terminate_backend(<pid>);` only after checking with the owning team.

## Failover

Patroni performs automatic failover if the primary is unreachable for 30 seconds. To fail over manually, for example before host maintenance, run `patronictl -c /etc/patroni.yml switchover --candidate <replica>` during low traffic.

After any failover, confirm the new primary with `patronictl list` and check that PgBouncer has reconnected by running `SHOW SERVERS;` on the PgBouncer admin console.

## Connection exhaustion

Symptoms are `FATAL: sorry, too many clients already` in application logs or PgBouncer `cl_waiting` above 50.

PgBouncer is limited to 400 server connections in total. Do not raise `max_connections` on Postgres as a quick fix. Instead find the service holding connections with `SHOW POOLS;` and restart or scale that service down.

## Disk space

The `PostgresDiskAlmostFull` alert fires at 85 percent disk usage. The most common cause is retained WAL from a replica or replication slot that stopped consuming. List slots with `SELECT slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) FROM pg_replication_slots;` and drop an inactive slot only after confirming nothing depends on it.
