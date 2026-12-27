# On-call Policy

This runbook describes how on-call works for the Larkspur platform team. Larkspur and every service named in these runbooks are fictional.

## Rotations

The platform team runs a weekly primary and secondary rotation. Shifts hand over every Monday at 10:00 UTC. The outgoing primary writes a handover note in the #platform-oncall channel listing open incidents, silenced alerts and anything still flapping.

Swaps are allowed if both engineers agree and the schedule in PagerDuty is updated before the shift starts.

## Severity levels

SEV1 means customers cannot pay or log in, or data is at risk. SEV1 pages primary and secondary at once and must be acknowledged within 5 minutes.

SEV2 means a major feature is degraded for many customers, or a SEV1 is likely if nothing is done. SEV2 must be acknowledged within 15 minutes.

SEV3 means a minor or internal-only problem. SEV3 alerts create a ticket and are handled during working hours.

## Escalation

If the primary has not acknowledged a page within the acknowledgement window, PagerDuty escalates to the secondary, then to the engineering manager on the escalation policy.

For any SEV1, the first responder declares an incident with `/incident declare` in Slack, which opens a #inc channel and assigns an incident commander. The incident commander coordinates and communicates; they should not also be debugging.

## Customer communication

During a SEV1 or SEV2 the incident commander posts a status page update within 20 minutes of declaring the incident, then at least every 30 minutes until resolved.
