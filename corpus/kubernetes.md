# Kubernetes Troubleshooting

Production runs on the `prod-eu-1` Kubernetes cluster. Use `kubectl --context prod-eu-1` for every command below.

## CrashLoopBackOff

A pod in CrashLoopBackOff is restarting repeatedly. Read the logs of the previous container with `kubectl logs <pod> --previous` and the recent events with `kubectl describe pod <pod>`.

Common causes are a missing secret or config value after a deploy, and a failing readiness dependency such as the database being unreachable.

## OOMKilled

If `kubectl describe pod` shows `Reason: OOMKilled`, the container used more memory than its limit. Raise the memory limit in the service's Helm values only after checking the memory dashboard for a leak; a steady climb over hours points to a leak, not an undersized limit.

## Node pressure

The `NodeMemoryPressure` alert means a node is evicting pods. Cordon the node with `kubectl cordon <node>`, then drain it with `kubectl drain <node> --ignore-daemonsets --delete-emptydir-data`. The cluster autoscaler replaces drained nodes within about 10 minutes.

## Scaling

Most services use a HorizontalPodAutoscaler targeting 70 percent CPU. To scale manually during an incident, run `kubectl scale deployment <name> --replicas=<n>` and add a note in the incident channel, because the autoscaler will override a manual scale once the incident is over.
