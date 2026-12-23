# Runtime

Workers, leases and how much runs at once.

## RUNTIME-001

**An exclusive lease runs alone.** Work already running drains first. While the request waits, only urgent or earlier exclusive requests go ahead of it; while the lease is held, nothing else starts.
check: test/machine-leases.test.ts "an exclusive suite drains running work before any already queued ordinary work can start"

## RUNTIME-002

**A timed lease ends with its process or its heartbeat.** A silent holder never blocks the machine for good. A process-bound lease, which workers and checks take when machine leases are on, instead lasts as long as its process or recorded child: after a missed renewal it is shown as stale and still blocks until `lease release --stale`.
check: test/machine-leases.test.ts "a live PID loses its lease when it misses a heartbeat and cannot renew it afterward"

## RUNTIME-003

**Pressure holds new work and never starves the machine.** While holding, no new ticket or agent joins the running ones and only a paused ticket may resume. An idle machine may still start one of each, unless an exclusive lease is held or awaited.
check: test/parallelism.test.ts "pressure sustained for a window holds admission, headroom sustained longer grows it again, with no flapping"
check: test/parallelism.test.ts "exclusive and local work stay bounded, provider waits lower that backend, and an idle machine always admits one"
