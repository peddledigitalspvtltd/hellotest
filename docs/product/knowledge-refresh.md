# Automatic project context refresh

Every project's Knowledge index is kept complete and current without anyone switching anything on. Each project is checked every 30 minutes, and a person with `knowledge.manage` can run a check immediately with **Refresh now**, pause the schedule, or choose another interval (1 minute to 24 hours) from the settings icon. Readers see the status but no management actions.

## What a check covers

All nine record kinds that the Knowledge index mirrors: Stories, Test Cases (including their automation status, test type and automation links), Test Runs, Test Run results, Defects, Test Suites, Test Modules, Releases and Sprints. Each record is compared with the fingerprint of its indexed snapshot, including linked child content that may not update the parent timestamp. A record is queued when it has no index, its index is not ready, or its content changed (for example after an improved serializer). Unchanged records repeat no extraction or embedding. Archived sources stay archived, and a record deleted from the product is left to the source-lifecycle sweep, which archives its index.

## How it runs

The check is the safety net behind live indexing. Edits already reach the index within seconds through the transactional outbox; the check finds anything that missed an event, predates the database triggers, was restored or imported, or was indexed by an older version.

- One bounded batch (60 records by default) runs every few seconds, across all projects, oldest due first. A cursor resumes after a restart. A database row lock with `SKIP LOCKED` serializes each project across replicas.
- Queued records go through the same outbox worker as live edits, so leases, retries, fairness between projects, redaction, access bindings and graph projection are unchanged. Who may read a record is decided when it is read (`required_permission`), not when it is indexed, so the check needs no person's identity and keeps working if its configurer leaves.
- The check waits while the project already has a long outbox backlog, so short intervals do not pile up work.
- Records that failed indexing are retried by a later check after six hours; a record the database rejected outright is not retried.
- The two recovery sweeps (index gaps and deleted records) also run when the worker starts and then every 30 minutes, so a stack that is redeployed often still catches up.

The last check's counts are shown under **Last refresh**: records checked, already current, queued (new and changed), and already waiting.

## Settings

`KNOWLEDGE_CONTEXT_REFRESH_INTERVAL_MS` (default 1,800,000, minimum 60,000) sets the interval given to new projects. `KNOWLEDGE_CONTEXT_REFRESH_BATCH_SIZE` (default 60, 5–200) sets the records checked per batch and `KNOWLEDGE_NATIVE_OUTBOX_BATCH_SIZE` (default 4, 1–12) the records indexed per two seconds. A project's own interval and pause are stored in `ai_knowledge_refresh`.

## Deployment

Run the normal database migration before starting the updated API profiles:

```sh
npm --prefix services/platform/backend run migrate
```

This adds `ai_knowledge_refresh` and advances the main-schema compatibility receipt to version 2. A one-time, recorded step (`knowledge-refresh-automatic-v1`) gives every existing project an automatic 30 minute schedule and keeps any interval that is not the old 5 minute default. Existing ingestion/source tables and data remain intact. The Knowledge worker must be running for both manual and periodic checks. The combined API owns this worker in the default deployment; capability deployments load it through `services/knowledge/backend/workers.js`. No new service is introduced.

The first check after deployment re-indexes records that were never indexed or were indexed before relationship passages and snapshot fingerprints existed, and Test Cases whose passage now includes automation. Expect a one-time burst of indexing, then only changes.

## Chatbot response flow

Ask HelloTest makes one intent-planning call, performs bounded permission-checked live and indexed retrieval (including additional rounds when needed), and passes the combined ContextPacket plus a compact retrieval summary to final synthesis. The intent-to-synthesis pause is 300 ms. Progress events are streamed using the existing SSE transport as actual stages complete; they are operational summaries, not private model reasoning.

The final model contract remains structured JSON with cited claims and optional supported presentations. Claims are ordered paragraphs of one response, not alternative answers to retrieval query variants. Authorization and citation validation still run before the answer is saved or displayed. If synthesis is unavailable, raw retrieved excerpts appear in a collapsed evidence section with an explicit model-failure message and the existing retry controls. They are not labelled as a completed model answer.

## Ownership and checks

- Backend coordinator: `services/knowledge/backend/services/knowledgeRefresh.service.js`; its worker task is registered in `services/knowledge/backend/workers.js` (a test fails if it is removed)
- Owned additive schema: `services/knowledge/backend/refreshSchema.js`
- Fingerprint reuse: `services/knowledge/backend/services/knowledgeRag.service.js`
- UI control: `services/knowledge/frontend/components/KnowledgeRefreshControl.tsx`
- Backend tests: `services/knowledge/test/backend/knowledgeRefresh.test.js` and, on real PostgreSQL, `knowledgeContextSweep.postgres.test.js`
- Browser checks: `services/knowledge/test/browser/knowledgeRefreshWorkspace.test.mjs`

Provider and server integration tests use controlled fixtures; deployment-specific credentials and provider availability require verification in the target environment.
