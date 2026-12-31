---
title: SQLite busy_timeout blocks the Node event loop — use JS retry with timer yields
author: Jeff
date: 2026-12-31
branch: main
id: l-b879f1a7
scope: repo
status: active
src: agent
---

## Decided
- Never recommend a large synchronous `PRAGMA busy_timeout` (e.g. 5000) for Node processes sharing a libSQL/SQLite file. The native wait blocks the event loop, so a sibling writer in the same process whose commit runs from a timer cannot commit until the timeout expires.
- The libSQL stores (`LibSQLJobStore`, `LibSQLOutboxStore`, `LibSQLQueueMessageStore`, `LibSQLSessionStore`, `LibSQLLockDriver`) retry `SQLITE_BUSY` in JS with an event-loop-yielding timer pause (`busyRetry`, default 20 attempts x 25 ms); store schema init clears its memo on failure so DDL retries next call.
- Use the client `timeout` option (applies to every pooled connection; keep it 0-100 ms) and `concurrency` to cap the default 20-connection pool.

## Tried and ruled out
- Setting `PRAGMA busy_timeout = 5000` and expecting a 300 ms timer commit to resolve the lock: the second connection's write failed only at 5005 ms because the synchronous wait starved the timer. Reproduced in the in-process experiment from issue #1405.

## Watch out
- `PRAGMA` statements are per connection in libSQL; a pragma issued on one connection does not reach later pooled connections. The `timeout` client option is the supported per-pool alternative.
- Migration lease release also retries `SQLITE_BUSY`; a failed release must not mask the migration error.
