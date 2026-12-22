# Baynun for Zapier

Purpose: the Zapier integration: triggers, actions, publishing. Last reviewed: 2026-12-15.

Zapier app on the public API v1 (issue #495). No custom code for customers.

| Kind    | Key                       | Baynun API                                      |
| ------- | ------------------------- | ----------------------------------------------- |
| Auth    | API key (`baynun_…`)      | `GET /api/v1/me` (connection label = workspace) |
| Trigger | `new_conversation`        | REST hook on `conversation.created`             |
| Trigger | `new_lead`                | REST hook on `lead.created`                     |
| Trigger | `conversation_handed_off` | REST hook on `conversation.handed_off`          |
| Trigger | `conversation_resolved`   | REST hook on `conversation.resolved`            |
| Hidden  | `agent_list`              | `GET /api/v1/agents` (agent dropdown)           |
| Action  | `send_message`            | `POST /api/v1/messages`                         |
| Action  | `add_knowledge_text`      | `POST /api/v1/knowledge/text`                   |

Instant triggers: turning a Zap on calls `POST /api/v1/hooks`; turning it
off calls `DELETE /api/v1/hooks/:id`. While building a Zap, Zapier shows
`GET /api/v1/hooks/sample?event=…`.

The key needs the scopes `messages:send`, `webhooks:manage` and
`knowledge:write` (Settings → Integrations).

## Tests

```sh
pnpm --filter @workspace/zapier test
```

Offline: `z.request` is replayed from `test/fixtures/baynun-api.json` and
`fetch` is stubbed to fail. The sample fixtures are checked against the API's
own `sampleWebhookEvent`, so they cannot drift.

## Publish (owner)

The repo carries no Zapier dependency. Publishing needs a Zapier developer
account and runs outside CI:

1. `cd apps/zapier && npm install zapier-platform-core@<version>` (outside
   the pnpm workspace install, or in a copy of this folder), and set
   `PLATFORM_VERSION` in `index.js` to the same version.
2. `npx zapier-platform-cli login`, then `npx zapier-platform-cli register "Baynun"`
   (first time) and `npx zapier-platform-cli push`.
3. Test in the Zapier editor, then submit the app for public review.
