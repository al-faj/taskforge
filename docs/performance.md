# Performance Engineering

TaskForge uses targeted database indexes, pagination,
bounded queries, and asynchronous background processing
to improve application performance.

## Historical Benchmark Results

Benchmark date: October 20, 2026.

### Environment

- Database: PostgreSQL 18.6
- Measurement: Prisma Client wall-clock latency
- Warm-up runs: 5 per workload
- Measured runs: 50 per workload
- Project dataset: 100 tasks
- Selected task: 101 comments
- Total measured executions: 350

### Results

| Operation | Median (ms) | p95 (ms) |
| --- | ---: | ---: |
| Task listing | 1.751 | 2.706 |
| Task search and pagination | 0.573 | 0.765 |
| Task count | 0.306 | 0.388 |
| Comment first page | 0.443 | 0.617 |
| Comment cursor - first | 0.526 | 0.810 |
| Comment cursor - middle | 0.466 | 0.483 |
| Comment cursor - later | 0.475 | 0.641 |

Each workload validates its expected result count.
Cursor pagination uses createdAt and id ordering.

These measurements include Prisma Client overhead.
They do not represent end-to-end GraphQL latency,
production throughput, or concurrent-user capacity.

## Optimization Strategies

- Composite indexes for tenant-scoped queries.
- Cursor pagination for activity and comment retrieval.
- Indexed task filtering and sorting.
- Background processing through Redis and BullMQ.
- Bounded observability metrics.
- Cached queue and outbox metric snapshots.

## Larger-Scale Verification

The isolated staging benchmark supports a synthetic
dataset of 14,500 tasks across 20 projects.

The staging scripts support execution-plan inspection,
API latency measurement, and worker/Redis outage recovery
verification.

Current release benchmark results should be recorded
separately from the historical measurements above.

## Engineering Trade-offs

- Indexes improve targeted reads but add write overhead.
- Pagination bounds response size but requires stable ordering.
- Asynchronous processing reduces synchronous request work
  but introduces eventual consistency.
- Cached metrics reduce collection overhead but may briefly
  reflect older infrastructure state.

## Benchmark Sources

- [Historical benchmark report](../backend/artifacts/performance/benchmark-5dc69def-0360-4341-a7c8-f0dfe0ef8764.json)
- [Earlier benchmark report](../backend/artifacts/performance/benchmark-ebb531db-706d-44ed-a3d9-138a3df6e8be.json)
- [Staging benchmark script](../staging/performance-benchmark.mjs)
- [Reliability verification](../staging/reliability-qa.mjs)
- [Staging instructions](../staging/README.md)

## Combined Deployment Benchmark

Benchmark date: November 28, 2026.

### Environment

- Isolated local Docker environment.
- Node.js 22, PostgreSQL 18 and Redis 7.
- Combined API and BullMQ worker.
- Application limit: 512 MiB RAM and 0.1 CPU core.
- PostgreSQL, Redis and Mailpit ran separately.
- Worker concurrency: 1.
- Worker idle blocking interval: 180 seconds.
- Heartbeat interval: 60 seconds.
- Redis idle measurement: approximately 600 seconds.

### Results

| Metric | Measured result |
| --- | --- |
| Stabilized idle memory | 154.6 MiB |
| Post-workload memory | 130.3 MiB |
| Highest observed peak memory | 185.29 MiB |
| Post-workload CPU snapshot | 0.02% |
| Observed OOM events | 0 |
| Filtered Redis commands during measurement | 104 |
| Estimated monthly filtered idle commands | 449,238 |
| Synthetic queue jobs completed | 3/3 |
| Mean observed job completion | 536.30 ms |
| Redis connectivity recovery | 9.34 seconds |
| Worker crash recovery | 130.48 seconds |
| Graceful container shutdown | 1.30 seconds |
| Functional backend QA | Passed |
| Backend regression | 928 tests across 58 files |
| Backend build and lint | Passed |

The previous stabilized configuration used a 60-second blocking interval
and 30-second heartbeat, producing an estimated 734,230 filtered monthly
Redis commands. The final configuration reduced that estimate by 38.8%.

### Limitations

- Memory measurements cover the application container only.
- CPU snapshots do not establish sustained throughput.
- Job completion measurements include 500 ms status polling.
- Redis estimates exclude selected operational commands and extrapolate
  local statistics to continuous 30-day operation.
- Actual managed Redis billing has not been verified.
- Redis outage testing verifies connectivity, not queued-job durability.
- Functional QA excluded frontend browser verification.
- Regression excluded dedicated real-database authentication, reminder
  and SMTP integration suites.
- Cold startup remains slow under constrained CPU.
- Production capacity and availability are not established.

## Large-Dataset GraphQL Benchmark — December 16, 2026

### Environment

- Isolated local Docker staging.
- 14,500 synthetic tasks across 20 projects.
- 200 checklist items, 200 activities, 100 notifications and 50 dependencies.
- Eight GraphQL workloads, 30 measured requests per workload.
- Request concurrency: 2.
- Total measured requests: 240.
- Failed measured requests: 0.

### Results

| Operation | p50 (ms) | p95 (ms) |
| --- | ---: | ---: |
| Projects | 21.44 | 25.35 |
| Task listing | 24.05 | 72.10 |
| Filtered tasks | 25.20 | 32.19 |
| Task details | 15.47 | 25.97 |
| Dashboard | 25.98 | 37.19 |
| Notification inbox | 22.56 | 28.50 |
| Activity history | 18.32 | 28.25 |
| Task dependencies | 19.19 | 21.11 |

All eight workloads achieved p95 latency below 73 ms.
All 240 measured requests completed without errors.

### Limitations

- Paced throughput ranged from 1.30 to 1.32 requests per second.
- The benchmark intentionally respected API rate limits.
- Results do not establish maximum throughput or production user capacity.
- Measurements were collected on a memory-constrained local host.
- Exact correspondence between the running staging images and the latest
  repository revision was not independently established.
- The existing email verification helper was used to recover the synthetic
  benchmark account without bypassing authentication.
