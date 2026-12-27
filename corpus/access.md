# Production Access

Engineers do not have standing write access to production systems.

## Requesting access

Request temporary production access in the access portal. Access is granted for up to 4 hours and requires approval from one other engineer on the platform team.

Read-only access to production database replicas is granted for up to 8 hours with the same approval.

## Break-glass access

During a SEV1, the incident commander can grant break-glass access without a second approver by running `/access breakglass <user>` in the incident channel. Break-glass access lasts 1 hour and every use is reviewed in the incident review.

## Customer data

Never copy customer data out of production, including into tickets, Slack or local files. Use the redacted query tool for debugging that needs customer records.
