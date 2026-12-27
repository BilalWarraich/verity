# Payments API Runbook

`payments-api` takes card payments and talks to the external payment processor. It is owned by the Payments team; the platform on-call is the first responder outside working hours.

## Service level objective

The SLO is 99.9 percent of payment requests succeeding over 28 days, which allows about 40 minutes of errors per 28 days. When more than 50 percent of the monthly error budget is spent, non-urgent deploys to payments-api are frozen until the budget recovers.

## 5xx error spike

The `PaymentsHigh5xx` alert fires when more than 2 percent of requests fail for 5 minutes.

First check whether a deploy went out in the last hour in the #deploys channel. If it did, roll it back before debugging further.

If there was no deploy, check the processor status page and the `processor_latency_seconds` dashboard. Errors from the processor itself are handled by degraded mode, described below.

## Degraded mode

When the payment processor is down, enable the `payments_degraded_mode` feature flag. In degraded mode payments-api queues authorisations for up to 30 minutes and retries them, and the checkout page shows a delay notice.

Degraded mode must be turned off within 30 minutes, because queued authorisations older than that are dropped. If the processor is still down after 25 minutes, escalate to the Payments team lead.

## Ownership

The Payments team lead is the escalation point for anything involving refunds, chargebacks or processor contracts. Platform on-call must not issue refunds.
