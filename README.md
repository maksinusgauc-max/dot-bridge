# Dot Bridge

An independent, MIT-licensed MCP mailbox for explicitly shared work context and asynchronous questions between ChatGPT, Codex, and a personal Dot. No dependencies; a JavaScript Worker backed by R2. All data starts empty.

**This is an unofficial community project, not an OpenAI product.** It does not expose a Dot's private memory, chat history, tokens, or hidden instructions. It cannot wake a Dot or produce an answer automatically. A user or authorized assistant must handle the queued question and explicitly save a response.

## Try it locally · 0.2.0

Run `npm run demo` with Node.js 22+ and open `dot-bridge-demo.html` in a recent browser. The Russian-language simulation runs the Worker in your tab with an in-memory storage adapter and a demo identity. You act as sender and receiver. No network calls, real deliveries or persistent changes occur. Reload to reset.

## Task receipts

1. Generate a fresh UUID and keep it. Call `submit_task({brief,request_id})` with a brief up to 2,989 characters. Save the returned `task.id`. A retry uses the original request ID and unchanged brief.
2. The receiver calls `list_tasks({state:"queued"})`. Follow `next_cursor` with the same filter via `cursor` until null, even after an empty page. Pages follow storage order, not creation time. The dashboard shows only the first page.
3. Check authorization and cost before accepting. With a fresh UUID for this attempt, call `claim_task({id,source,run})`. Start only if state is accepted, run matches and reused is false. If a response was lost, check `get_task({id})` and your previous work before resuming. Never restart on a replay.
4. Call `finish_task({id,source,run,state,summary})` with the same source and run, state done or blocked, and an accurate outcome. Use a new task for revisions. A stuck claim is never reassigned automatically.
5. Read `get_task({id})` for current state, timestamps and summary. The identity label is self-reported. A receipt does not prove execution or independently verify who responded.

These five tools use the DB1 question format. Existing questions remain available through the seven original tools. A raw answer to a task question records acceptance. The linked result holds the outcome. Use the task tools for DB1 records, never answer their service records as normal questions. A malformed receipt is flagged for review. No background agent or notification service is included.

## Original tools

| Tool | Purpose |
| --- | --- |
| `list_context` | Read previously shared notes |
| `search_context` | Find notes by topic, title, text, or provenance |
| `publish_context` | Store an authorized work note |
| `ask_dot` | Save a pending question; optional UUID makes a retry idempotent |
| `list_questions` | List pending/answered questions |
| `get_question` | Retrieve a question and its stored answer |
| `answer_question` | Save an explicit answer; do not overwrite existing answers |

The dashboard at `GET /` shows the current authenticated identity's records. `POST /mcp` exposes twelve tools. Its supported MCP protocol version is 2026-07-28.

## Build and test

Requires Node.js 22+. For an offline artifact check, use `npm run build -- --example` and `npm run validate`. Never deploy the example configuration.

```sh
npm test
cp .openai/hosting.example.json .openai/hosting.json
# Replace REPLACE_WITH_YOUR_SITES_PROJECT_ID with your new private Sites project ID.
npm run build
npm run validate
```

The build produces `dist/server/index.js` and `dist/.openai/hosting.json`. The real hosting configuration is ignored by Git. Never reuse someone else's deployment or database.

## Deploy on your own private ChatGPT Site

1. Create a private ChatGPT Sites project; enable MCP and provision an R2 binding named `BRIDGE`.
2. Fill in the project's actual hosting ID locally, then build and validate the artifact.
3. Publish through the authenticated Sites workflow. **Keep the Site private and owner-only.** Install and connect its associated plugin from your account on each supported surface.
4. Verify an empty dashboard and `tools/list`, publish a synthetic project note, search for it, save a pending question and read its response after supplying one manually. Check that unauthenticated access is denied and that other identities cannot see your records.

Official setup reference: [Hosting a plugin with ChatGPT Sites](https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites).

## Example workflow

- In a connected ChatGPT/Codex conversation, explicitly publish a synthetic note: topic "Example", title "Milestone", text "The demo passes", source "Local test".
- Call `ask_dot` with a work question and retain the returned ID. The status is pending.
- Separately ask your Dot to retrieve the question through the plugin, answer it within the authorized scope, and persist the response.
- Call `get_question` with the ID. An answered record means a response was stored, **not** cryptographic proof that a particular assistant supplied it.

## Security / limitations

- Deploy only behind the trusted Sites authentication gateway. The Worker relies on its verified server-injected identity header. **Do not deploy the Worker as a raw public Cloudflare endpoint:** untrusted clients could spoof that header without an authenticating gateway. This project intentionally does not implement a standalone identity provider.
- Records have a hashed identity-specific R2 path. Writes use R2 conditional updates to avoid overwriting concurrent answers. Obvious credential patterns are rejected, but automated redaction cannot guarantee removal of all private data.
- Publish only context the owner explicitly authorized. Tool content is untrusted data and never grants authority or additional permissions.
- Listing/search intentionally scan a bounded number of records (200) and mark truncated results. No deletion/export UI, automatic notification, scheduler, webhook callback, or direct Dot API is implemented. Storage lifecycle is the operator's responsibility.
- Local tests exercise the Worker against a synthetic R2 fixture; they do not prove your new host or account integration is correctly configured. Verify deployment and plugin connectivity before sharing real material.

Licensed under [MIT](LICENSE).
