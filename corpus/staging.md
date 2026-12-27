# Staging Environment

Staging mirrors production at a smaller scale and is shared by all teams.

## Deploys to staging

Deploys to staging are allowed at any time, including weekends and the year-end freeze. Staging deploys skip the canary step and replace all pods at once.

## Data

Staging uses synthetic data generated nightly. Production data must never be copied to staging.

## Resetting staging

To reset the staging database to the nightly snapshot, run the `reset-staging` job in the CI system. Tell the #staging channel before running it, because it interrupts other teams' testing.
