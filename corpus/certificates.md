# TLS Certificates

Public certificates are issued by Let's Encrypt and renewed automatically by cert-manager 30 days before expiry.

## Expiry alerts

The `CertificateExpiringSoon` alert fires when a certificate has fewer than 14 days left, which means automatic renewal has already failed at least once.

Check the certificate status with `kubectl get certificate -A` and look at the events of the failing one with `kubectl describe certificate <name> -n <namespace>`. The most common cause is a DNS-01 challenge failing because the DNS provider API token expired.

## Manual renewal

To force a renewal after fixing the cause, run `cmctl renew <name> -n <namespace>`. Renewal usually completes within 5 minutes.

## Internal certificates

Service-to-service TLS uses certificates from the internal Vault PKI with a 72-hour lifetime. They rotate automatically and are not covered by the expiry alert.
