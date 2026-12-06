# @hellotest/ai

AI assistance, story/case/defect generation, assurance and impact-review interfaces.

### Authoring and recovery behavior

The AI workbench separates editable instructions from inspected evidence packs,
keeps model and batch settings behind disclosure, and shows elapsed generation
time without manufacturing pipeline stages or confidence percentages. Draft
checks verify local completeness; a reviewer still decides correctness and
coverage. On small screens Context and Checks open as overlays while draft steps
use a readable stacked layout. Stop is available when the owning workflow supplies
an AbortController. Stopping a browser wait does not promise provider cancellation.

AI case improvement preserves the bounded original Story and authored steps,
Gherkin and parameter values during both inbound HTTP 413 reduction and provider
context-size reduction. Optional text evidence can be dropped with an explicit response
notice. Requests containing screenshots do not use text-only size recovery, because
that would invalidate image citations. Case-authoring instructions up to 18,000 characters are accepted intact;
larger context returns 422 instead of silently cutting an evidence pack.

Scheduled generation retries only explicit HTTP 429 rejection or local circuit/
capacity rejection before dispatch. Rate recovery sets the durable queue's
`next_run_at`; it does not hold a worker asleep. Truncated/invalid output,
credentials failures, and ambiguous network/timeouts fail the job for review.
Check the job and any saved pending-review drafts before manually submitting a
new generation after an ambiguous failure: the provider may already have completed
or charged that request. This policy avoids up to twenty automatic paid repeats
that the previous broad HTTP 502/504 classification could trigger.

Live provider speed and grounding depend on configured integrations and available
project knowledge. Structured artifact generation presents validated complete
proposals, not raw provider token streams.

### Files attached to a Story

Test Case generation reads every file attached to the Story, not only the three newest text files. A provider request
cannot take an archive, so the host does what an archive would have done for a person
(`backend/services/storyEvidenceBundle.js`): it opens the files, compresses what it finds and sends one bounded bundle.

- **Manifest.** Every file is listed with what happened to it (`excerpt`, `attached`, `metadata_only`, `unavailable`,
  `handled_elsewhere`) and a reason when it was not read. The model is told to use a file only when it matches the Story's
  title, description or acceptance criteria and to ignore the rest, so an unrelated file costs one line.
- **Text.** Text, Markdown, CSV, JSON, HTML, Word, PowerPoint and Excel files are reduced to their words: markup and repeated
  whitespace removed, repeated lines dropped, long files kept head and tail. Up to 24,000 characters are shared fairly, so one
  long document cannot starve a short one. PDFs are read when the Knowledge text extractor (Apache Tika) is configured and are
  reported as not inspected otherwise.
- **Zip files.** A `.zip` is opened (40 members, size and ratio bounded, nothing written to disk, encrypted and nested
  archives refused) and each member is listed under its container.
- **Mockups and screenshots.** Up to four images go to the model as bounded PNG/JPEG/WebP. An image that does not fit is
  re-encoded smaller when ffmpeg is installed (`HELLOTEST_FFMPEG_PATH` overrides the binary) and is reported as not inspected
  otherwise. Images from the Story are never copied again as project evidence.
- **Screen recordings.** Up to three evenly spaced frames of each video (120 MB limit) become ordered, time-stamped images, so
  a recorded flow reaches the model as the screens it passes through. This needs ffmpeg; without it the video is listed with
  that reason. Audio and motion between frames are not inspected.
- **Model support.** When the selected integration is configured without image support, no image or frame is sent and the
  manifest says so. Unreadable files never stop generation.

The workflow Test Case Generation node, the interactive designer and the background generation job all use it. Attachments
carrying a Postman collection, HAR, OpenAPI document or cURL stay on the reviewed API contract path.

#### Which features read attachments

Every feature uses the same helper (`backend/services/attachmentEvidence.js`), so the files are opened, compressed, ranked and
bounded the same way and none of them can fail because of a file.

| Feature | Reads | Images |
| --- | --- | --- |
| Test Case generation (designer, job, workflow node) | Story files | up to 4 mockups or recording frames |
| Test Case improvement | Story files and the Test Case's own files | optional, shared allowance with the author's images |
| Story completion | Story files, cited like any other evidence | optional, shared allowance |
| Story Assurance and Story impact analysis | Story files, cited by reference | up to 2 |
| Test Case Assurance and Test Case impact analysis | the Test Case's files and those of the first two linked Stories | up to 2 |
| Grooming | Story files (text); a file counts as evidence only when its text was read | none (text only) |
| Failure Analyst | screenshots of the first three failed steps | up to 3 |

Images that come from saved attachments are optional input. If the selected integration is configured without image support,
or the provider rejects images, the request is sent again without them and the model is told they were not delivered
(`optionalImageUrls` in `llmHttpClient`); images the author supplied stay required and still stop the request with an
actionable error. Each reviewed result reports what was used (`attachment_evidence`: files, read, images sent, not inspected).
Defect drafting and triage keep their own grounded run-evidence images; the shared review engine shortens long evidence text
instead of refusing a request that is only slightly over its 48 KB input budget (`evidence_trimmed`).

### Artifact and screenshot contracts

The shared model boundary validates the native artifact fields before feature-specific
grounding and domain validation. One format-only correction can run within the original
deadline, preserving the original evidence and images. Missing facts remain explicit
questions or field gaps; the application does not invent prose to satisfy a required field.

| Feature | Required model output |
| --- | --- |
| Story creation/completion | Title, description, acceptance criteria, priority 1–5; missing acceptance evidence needs an explicit open question. |
| Test Case generation/improvement | Title, description, priority, configured active type, parameter declarations and ordered actions with expected results, or the requested complete Gherkin. |
| Defect creation/improvement | Title, description (`message`), reproduction, expected/actual results, severity and canonical priority; unsupported factual fields remain empty with named gaps. |
| Defect triage | Supplied Defect IDs, permitted category, explanation and exact field citations. Priority and readiness remain host-owned. |
| Smart Run | Supplied Test Case IDs, concise reasons and allowed citations. Risk ranking, eligibility and acceptance remain host-owned. |

New Test Case inputs default to Run Params: generated declarations use `r.name`
and authored references use `@r.name`. Explicit Test, Suite and Run identities are
preserved through preview and Library acceptance. Existing library data retains
its stored scope; the Test Params dialog can migrate an accepted case between
Run and Test scope together with its source, API and authored-text references.

All seven authoring/review paths accept explicit reference screenshots. Defect Improve,
triage and Smart Run forward them through their actual API/model path. Saved attachments
are not fetched implicitly. The frontend prepares one raster at a time, bounds its
long edge to 1,280 pixels and adapts JPEG quality within the existing aggregate budget.
The API verifies canonical base64, PNG/JPEG/WebP headers and dimensions before dispatch;
deduplication precedes evidence-catalog construction. Original binary content is omitted
from LLM traces. Unsupported vision models fail explicitly instead of substituting
text-only generation. Smart Run requires a model when screenshots are selected.

AI Controls shows the native required fields separately from optional custom JSON
Schema constraints. Each supported feature exposes an image-count/encoded-size limit
and low/automatic/high image detail. Low detail is the token-conscious default; high
detail can help small screenshot text at greater provider cost. Provider image-token
accounting remains authoritative. Explicit integration `config.supports_vision: false`
blocks image dispatch without guessing capability from a model name.

- `frontend/`: screens, components, hooks and the owning API client. `entry.ts` exposes lazy release views.
- `backend/`: API routes, use cases and owning workers. `server.cjs` starts this profile through the shared runtime.
- `test/`: focused backend, frontend and browser checks where available.
- `package.json`: explicit npm exports/code dependencies and `hellotest` product prerequisites/feature ownership.
- `dist/ui/`: generated UI manifest and assets; never commit these files.

From the repository root:

```sh
npm run dev --workspace @hellotest/ai
npm run dev:api --workspace @hellotest/ai
npm test --workspace @hellotest/ai
npm run build --workspace @hellotest/ai
```

Run `npm run setup` first. Development uses the shared shell; the API requires configured foundation infrastructure. Cross-owner imports use declared `@hellotest/...` exports. This private workspace still depends on repository runtime adapters and the shared schema.

Read [CONTRIBUTING](../../CONTRIBUTING.md) for setup/debugging and [capability packaging](../../docs/architecture/capability-packaging.md) for selection, flags, permissions and release compatibility.
