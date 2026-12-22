# Dot Bridge

An independent, MIT-licensed MCP mailbox for explicitly shared work context and asynchronous questions between ChatGPT, Codex, and a personal Dot. No dependencies; a JavaScript Worker backed by R2. All data starts empty.

**This is an unofficial community project, not an OpenAI product.** It does not expose a Dot's private memory, chat history, tokens, or hidden instructions. It cannot wake a Dot or produce an answer automatically. A user or authorized assistant must handle the queued question and explicitly save a response.

## Tools

| Tool | Purpose |
| --- | --- |
| `list_context` | Read previously shared notes |
| `search_context` | Find notes by topic, title, text, or provenance |
| `publish_context` | Store an authorized work note |
| `ask_dot` | Save a pending question; optional UUID makes a retry idempotent |
| `list_questions` | List pending/answered questions |
| `get_question` | Retrieve a question and its stored answer |
| `answer_question` | Save an explicit answer; do not overwrite existing answers |

The dashboard at `GET /` shows the current authenticated identity's records. `POST /mcp` exposes the seven tools. Its supported MCP protocol version is 2026-07-28.

## Build and test

Requires Node.js 22+ and Bash.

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
