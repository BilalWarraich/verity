# Analytics Warehouse Runbook

The analytics warehouse `pg-analytics` is a separate PostgreSQL cluster used for reporting. It is not on the customer request path, so problems with it are SEV3 unless a customer-facing report is broken.

## Replication lag

The analytics replica is allowed to fall up to 15 minutes behind, because it replays a nightly batch load. The `AnalyticsReplicaLag` alert fires only when lag exceeds 15 minutes for an hour.

## Long-running queries

Analysts' queries are cancelled automatically after 30 minutes by `statement_timeout`. Do not terminate queries on pg-analytics during the nightly load window from 01:00 to 03:00 UTC.

## Disk space

Old partitions are dropped by the retention job, which keeps 13 months of data. If the disk fills, check that the retention job ran in the last 24 hours.
