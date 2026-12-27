# Deploys and Rollbacks

All services deploy through Argo CD from the `main` branch of their repository.

## Deploy windows

Deploys are allowed Monday to Thursday, and on Friday until 15:00 UTC. There is no deploy window on weekends. Hotfixes outside the window need approval from the on-call engineering manager.

During the year-end freeze, from 20 December to 3 January, only hotfixes for SEV1 or SEV2 incidents are deployed.

## Canary releases

Every production deploy starts as a canary taking 5 percent of traffic for 15 minutes. Argo Rollouts promotes the canary automatically if its error rate and p99 latency stay within 10 percent of the stable version, and aborts it otherwise.

## Rolling back

To roll back a service, run `argocd app rollback <app> <revision>` or use the Rollback button in the Argo CD UI. Find the previous healthy revision with `argocd app history <app>`.

A rollback does not revert database migrations. Migrations must be backwards compatible with the previous release, which is checked in code review.

After a rollback, post in #deploys with the reason and open a ticket for the owning team.
