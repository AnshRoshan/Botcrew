# Deployment topology and capacity boundary

The supplied [Compose topology](../deploy/docker-compose.yml) is a single-host,
single-web-instance installation with PostgreSQL and an optional, separately
supervised queue worker. Start with that topology and the deliberate
[always-on setup](ALWAYS-ON.md). A worker process is distinct from an HTTP
replica. This document describes the current boundary; it does not authorize
starting pending work or describe a supported high-availability deployment.

## Scalability and reliability checklist

| Capability | Current status | Scope and remaining gap |
|---|---|---|
| Horizontal scaling | Partial | The database-backed worker has bounded consumer concurrency, defaulting to one. Competing consumers use atomic claims, and queue admission respects the workspace pause. See [queue claim](../src/worker/claim.ts), [configuration](../src/lib/queue-worker-config.ts) and [ownership](QUEUE-ATTEMPT-OWNERSHIP.md). This is not a validated replicated web tier, failover topology or capacity guarantee. |
| Durable heavy work queue | Implemented for the queued paths | Scheduled routines, watches, digests, suites and supported ingress work can be persisted in PostgreSQL; due queue work has claims, leases, bounded retry rules and presence monitoring. Keep the worker opt-in, review pending work before enabling it, and inspect uncertain attempts instead of automatically replaying them. Interactive replies still execute in the request, and routines have the documented fallback when no live consumer is available. See [queue API](../src/lib/work-queue.ts), [job rules](../src/lib/jobs.ts) and [always-on setup](ALWAYS-ON.md). |
| Stateless web servers | Partial | Sessions, memberships, queue records and recorded usage live in PostgreSQL, but in-flight streams and process-local controls/caches remain. [Attachment bytes](ATTACHMENT-STORAGE.md) are stored separately from database references. A shared database alone is not enough to establish safe interchangeable web replicas. |
| Load balancing | Deferred; not required by the supplied single-instance topology | The supplied Compose deployment does not include a load balancer. Configure and verify the intended HTTPS ingress and request limits as described in [request envelopes](REQUEST-ENVELOPES.md). A healthy schema probe is not proof of completed work, end-to-end failover or available provider capacity. |
| Circuit breaking | Partial | [Gateway retry rules](../src/lib/model-gateway.ts) bound attempts and the durable [model budget](../src/lib/budget.ts) bounds app completion admission when configured. Routine fatigue, watch failure pauses and the [approval-denial guard](../src/lib/channel.ts) provide different stop signals. These mechanisms do not form a shared, provider-wide open/half-open circuit breaker or guarantee billing outcomes. |
| Idempotency | Implemented for selected operations; not universal | Unique workspace-scoped [queue keys](../src/db/schema.ts) and atomic scheduling admission deduplicate known occurrences. Ingress uses its specific provider or caller identity where supported. A request without a stable delivery identifier is not equivalent to a retry of a known occurrence; consult [channel contracts](GENERIC-CHANNEL-PROTOCOL.md). Recorded evidence and refusal of uncertain replay do not promise exactly-once external delivery. |

The disposable [deployment smoke](../scripts/deployment-smoke.sh) exercises
competing database claims, pause/claim ordering, atomic occurrence admission,
expired-attempt refusal, completion persistence and the concurrent model-attempt
budget. It also checks schema readiness, worker configuration, heartbeats and
container replacement with persistent attachments. These are bounded synthetic
checks, not sustained capacity measurements. Confirm actual successful runs for
the exact candidate using the [release checklist](RELEASE-CHECKLIST.md).

## Scaling decisions before any larger topology

- Keep one web instance and one deliberate worker service until the intended
  workload exceeds demonstrated capacity. Measure queue waiting age, stalled
  leases, database connections, timeouts, latency and error outcomes on a
  controlled staging installation. Increase consumer concurrency only after
  measuring available database and provider headroom. A configuration range is
  not a recommended production throughput.
- Before considering several web replicas, define a verified shared attachment
  storage policy, a compatible database/schema and session configuration, and
  deployment-wide request and admission controls. Process-local throttling is
  not fleet-wide enforcement. Budget all process connection pools together and
  do not let different application versions write incompatible schemas. Retain
  one reviewed upgrade/recovery procedure.
- If a load balancer is actually required, verify readiness routing, HTTPS
  origin/cookie behavior and streaming during a controlled restart. Exercise
  synthetic identities, read-only or harmless fixture data, and interrupted or
  competing operations against isolated staging. Do not use production jobs,
  external destinations or paid provider usage to establish concurrency proof.
  Until these checks pass, multi-host web replicas and high availability remain
  outside the release scope.

Do not introduce a separate queue service, orchestration platform or distributed
cache merely because a checklist names one. PostgreSQL and the existing worker
are appropriate building blocks for the current single-host scope; add
infrastructure only when a demonstrated requirement and a verified operating
plan justify it.
