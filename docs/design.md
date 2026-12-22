# Design

- Cloudflare Worker ESM and an R2 binding named BRIDGE.
- A trusted ChatGPT Sites gateway supplies the authenticated identity. Identity is not inferred from MCP arguments or client metadata. This trust boundary is mandatory.
- Context notes and questions live under separate prefixes derived from SHA-256 of user identity. Fresh namespaces are empty.
- Context notes are immutable inserts. Questions transition from pending to answered using conditional storage operations. UUID-based retries are deterministic per identity.
- JSON RPC input is bounded and validated. Private data is never returned across separately authenticated namespaces. The read-only dashboard escapes displayed values.
- No external API requests, model calls, chat-history access, automatic wake, or credential storage.
- The deployment operator must secure private storage, maintain retention, and verify the host injects authenticated identity. No generic public-host installation is supported.
