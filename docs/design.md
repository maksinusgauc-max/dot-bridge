# Design

## Task compatibility

Each task is a question beginning with `[DB1 TASK] `. Acceptance creates a deterministic result slot using the parent ID as request ID, with text `[DB1 RESULT] <parent-id>`. A conditional answer on the parent stores the DB1 receipt with run UUID and result ID. Concurrent claimants share the same slot. Only one parent answer wins. A retry can recover a slot created before an interruption. Completion conditionally answers that linked slot. The task reader checks both directions, run and source. Both clients must share the same authorized namespace. The original question tools remain available, so run IDs coordinate cooperative clients and do not authenticate agents.

The read-only task listing follows opaque R2 cursors, scans at most 200 question records across ten storage pages per call, and only returns task records. An empty filtered page may have a continuation. The standalone demo is separate from the deployment and uses ephemeral storage.

- Cloudflare Worker ESM and an R2 binding named BRIDGE.
- A trusted ChatGPT Sites gateway supplies the authenticated identity. Identity is not inferred from MCP arguments or client metadata. This trust boundary is mandatory.
- Context notes and questions live under separate prefixes derived from SHA-256 of user identity. Fresh namespaces are empty.
- Context notes are immutable inserts. Questions transition from pending to answered using conditional storage operations. UUID-based retries are deterministic per identity.
- JSON RPC input is bounded and validated. Private data is never returned across separately authenticated namespaces. The read-only dashboard escapes displayed values.
- No external API requests, model calls, chat-history access, automatic wake, or credential storage.
- The deployment operator must secure private storage, maintain retention, and verify the host injects authenticated identity. No generic public-host installation is supported.
