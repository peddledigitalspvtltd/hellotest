// Versioned, deterministic HelloTest product context. This catalog is kept
// separate from the retrieval engine so feature guidance can evolve without
// coupling product language to database/vector implementation details.
const PRODUCT_HELP_VERSION = "2026.12.06";

const PRODUCT_HELP_SECTIONS = Object.freeze([
  {
    id: "workspace-navigation",
    title: "Workspace, projects, and application navigation",
    aliases: ["workspace", "project", "application type", "navigation", "permissions", "roles"],
    content: "HelloTest is organized by workspace, project, and application type. A project can contain multiple application workspaces. Navigation and visible actions are governed by feature flags plus workspace and project permissions, so a missing area or action should first be checked against the user's current project, application, role, and enabled features."
  },
  {
    id: "knowledge-repository",
    title: "Knowledge Repository ingestion and search",
    aliases: ["knowledge repo", "knowledge repository", "context studio", "ingest", "upload document", "hybrid search", "collection"],
    content: "Knowledge Repo can index selected Stories, Test Cases, Test Runs, Defects, text, chat notes, URLs, and supported files into reusable collections. Processing validates the input, extracts or accepts supplied text, redacts supported sensitive identifiers, neutralizes instruction-like content, versions the source, preserves document and section context, chunks the content, and builds hybrid lexical and semantic indexes. PDF and Office extraction uses the configured Apache Tika service. Images need a user-supplied caption; audio and video need a transcript. The source inventory shows whether content is searchable, needs extraction, or failed and can be retried. Search results are citation-ready and remain project and permission scoped."
  },
  {
    id: "knowledge-context-graphs",
    title: "Knowledge Graph and Context Graph exploration",
    aliases: ["knowledge graph", "context graph", "graph map", "evidence inspector", "graph visualization", "recorded context"],
    content: "In Knowledge Repo → Context Studio, choose Knowledge graph to explore current authorized source records and the meaning of their directed relationships. Search for a record, select it, and explore its neighborhood. Use Map or List, filter record type, relationship or provenance, and select a record or link to inspect its source revision and supporting evidence. Curated aliases and relationship suggestions remain subject to the existing review permissions. Choose Context graph to inspect your own recorded AI retrieval tasks, selected source revisions, access checks and saved outcomes. Filter by feature and recording dates, then open a task. The timeline distinguishes when an event occurred from when it was recorded. Stale or expired evidence is labeled, and evidence unavailable with your current permissions is omitted. Live project snapshots describe a past observation without asserting that the content is still current. A recorded retrieval does not prove every passage reached the model; recorded proposals and responses do not establish approval or successful execution. Graph views are bounded and may show explicit gaps; they are not complete historical snapshots of the project."
  },
  {
    id: "ask-hellotest",
    title: "Ask HelloTest grounded assistant",
    aliases: ["ask hellotest", "chatbot", "assistant", "ai chat", "grounded answer", "context injection", "citations"],
    content: "Ask HelloTest classifies each question as product guidance, current project facts, project analysis, or a mixed request. Open Ask HelloTest in the current project and application, choose an active project-compatible LLM, and ask your question. Product usage questions return a cited Product guide. Project questions combine permitted current records with relevant Knowledge Repository evidence through the built-in HelloTest MCP context service. Retrieval expands within its limits when evidence is incomplete; the completed answer and its citations appear together after access and grounding checks. Source selection and Add context narrow the evidence boundary. Evidence only returns deterministic citation-backed current facts or passages without model synthesis. AI answers require a configured LLM; model failures offer retry or evidence search instead of inventing conclusions. Follow-up questions use recent conversation to resolve references and still retrieve fresh project evidence."
  },
  {
    id: "workflows-foreach",
    title: "Agentic workflow editor and For Each loops",
    aliases: ["foreach", "for each", "loop over items", "loop", "continue", "done", "workflow editor", "loop body"],
    content: "In Agentic Studio → Workflows, add a For Each loop to process an array through connected workflow nodes. Select the connected workflow mode, map the array source, and set the batch size and maximum iterations. Connect the Loop output to the first body node, the final body node back to the loop's Continue input, and the Done output to the next step after the loop. Batch size 1 processes individual items. Each batch runs its connected body before the next batch begins. Done collects the actual returned body outputs after all batches, including an empty result when the source array is empty. Branches inside the body must return to the same loop; arbitrary cycles and connections that leak body nodes outside the loop are rejected. Inspect execution input/output and iterations to identify a failed batch. Connections and models must be configured for the body nodes before running."
  },
  {
    id: "sprint-automator",
    title: "Sprint Automator setup and execution",
    aliases: ["sprint automator", "sprint automation", "sprint workflow", "stories api", "max cases per story"],
    content: "Open Agentic Studio → Workflows → Sprint Automator in the intended project and application. In Sprint Automator setup, choose a permitted Sprint, an authenticated managed Stories API connection, a compatible model, case count, authoring format, and generation guidance. Configure the connection for this installation's API base and X-API-Key authentication; keep credentials in the managed connection. Save the workflow, check readiness, and run the Sprint trigger using the saved Sprint ID. The workflow reads every paginated Sprint Story within its supported limits, then processes each Story through assurance, Test Case generation, case quality review, and eligible automation generation. Successfully generated manual cases are saved to the Library as AI generated Drafts with Review pending. Missing automation inputs preserve the saved cases and are shown in the result. Web automation requires a reviewed start URL; API-only cases use their supplied API contracts. Review execution node data, missing inputs, and the saved Library links before treating automation as ready. A passing Test Engine run is required to establish executed behavior."
  },
  {
    id: "mcp-servers",
    title: "HelloTest MCP server and external tool connections",
    aliases: ["mcp", "mcp server", "enable tools", "discover tools", "connect and inspect", "tool connection"],
    content: "Open Agent Studio → MCP Servers in the selected project. The built-in HelloTest server is available through the signed-in user's current project permissions; Connect & inspect shows its endpoint and discoverable tools. Tool availability also depends on enabled application features. For an external server, choose Create MCP server, provide a connection name, endpoint and supported authentication, then Test connection and discover tools. Inspect the tool contracts, select the tools this connection may use, and Save connection. Discovery does not execute tools. Enabling a tool does not grant extra project permissions. External host connections use project-bound expiring credentials; keep credentials in the secure connection or host configuration. Mutating HelloTest tools first prepare an immutable action plan. The originating user reviews it under MCP Servers → Action plans and authorizes the exact plan before execution. The model cannot approve its own plan. Use operation discovery and exact returned schemas for additional supported application capabilities."
  },
  {
    id: "stories-delivery",
    title: "Stories, Backlog, Sprints, and Releases",
    aliases: ["story", "requirement", "backlog", "acceptance criteria", "sprint", "release", "fix version", "traceability"],
    content: "Stories capture requirements, description, acceptance criteria or specifications, priority, delivery metadata, and traceability to Test Cases. Backlog, Sprint, Release, and fix-version fields organize delivery scope. Coverage views use linked Test Cases as traceability evidence; zero links is uncovered, while one link is a review signal rather than proof that every acceptance boundary is covered."
  },
  {
    id: "test-design",
    title: "Test Cases, Gherkin, Shared Steps, parameters, and datasets",
    aliases: ["test case", "gherkin", "scenario outline", "examples", "shared step", "test parameter", "test data", "dataset"],
    content: "Test Cases support structured and Gherkin authoring, including Feature, Background, Scenario or Scenario Outline, behavior steps, parameters, and Examples linked from datasets. When example data is present, the scenario is treated as a Scenario Outline. Shared Step Groups provide reusable behavior. Test data and parameters can be scoped to cases, groups, suites, and runs; sensitive values remain masked and should not be rendered into visible step text. Test Cases can link to Stories, suites, modules, authors, reviewers, automation metadata, and execution evidence."
  },
  {
    id: "suites-modules",
    title: "Suites, modules, and reusable test organization",
    aliases: ["suite", "module", "suite filter", "reorder module", "reorder test case", "create test case in module"],
    content: "Modules organize related Test Cases and can create or associate cases within that scope. Suites assemble selected Test Cases for repeatable execution and can use combined filters to narrow candidates. Suite modules and list-view Test Cases can be reordered where ordering controls are available; the stored order is used when building a run."
  },
  {
    id: "runs-execution-context",
    title: "Runs, environments, configurations, schedules, and results",
    aliases: ["test run", "execution", "environment", "configuration", "browser", "device", "schedule", "result", "failed run", "blocked"],
    content: "A Test Run snapshots its selected Test Cases and execution context so results remain reproducible. Execution context can include environment, configuration targets such as browser or device, dataset rows and parameter values, Release, Sprint, and Build. Run results record passed, failed, blocked, skipped, or other configured outcomes and can provide evidence for failure analysis, automation readiness, and Defects. Schedules create repeatable run plans from an authorized project scope."
  },
  {
    id: "bugs",
    title: "Defects, triage, duplicate review, and traceability",
    aliases: ["bug", "defect", "issue", "triage", "duplicate bug", "root cause", "regression", "attachment", "comment"],
    content: "Defects capture title, description, type, status, severity, priority, root cause, regression flag, environment, build, release or fixed version, attachments, and comments. Impacted Test Cases, suites, modules, Stories, and Test Runs provide traceability. Before creation, duplicate review can narrow candidates using selected Test Cases or modules and let the user inspect matches or continue. Defect detail can retain comments and attachments and can map relevant Defect information into a new Test Case."
  },
  {
    id: "automation",
    title: "Automation, recorder, and object repository",
    aliases: ["automation", "recorder", "object repository", "locator", "selector", "binding", "playwright", "selenium"],
    content: "Automation features connect executable coverage to Test Cases and reusable steps. The recorder and object repository retain page or screen intent, locator bindings, platform metadata, source, confidence, and usage evidence. Low-confidence or duplicate bindings should be reviewed before reuse. Automation planning should consider case readiness, shared behavior, stable data boundaries, recent failures, and target environment constraints."
  },
  {
    id: "reports-quality",
    title: "Reports, dashboards, coverage, and quality readiness",
    aliases: ["report", "dashboard", "metric", "coverage", "quality", "readiness", "risk"],
    content: "HelloTest reports and quality dashboards summarize current authorized project evidence such as Story coverage, Test Case quality and automation readiness, Run outcomes, and open Defect risk. Metrics should be interpreted with their methodology and underlying records; a count is a signal, not by itself a release decision. Ask HelloTest can combine these current facts with cited Knowledge Repo context to explain risks and evidence gaps."
  },
  {
    id: "settings-integrations-ai",
    title: "Settings, integrations, and governed AI configuration",
    aliases: ["settings", "integration", "llm", "base url", "api key", "ai configuration", "feature flag", "prompt mapping"],
    content: "Workspace administrators govern roles, permissions, feature flags, localization, integrations, and prompt-to-LLM mappings. AI capabilities reuse an active, project-compatible LLM integration's model, Base URL, and API key. Knowledge embeddings use that same governed integration when its provider supports embeddings and automatically fall back to deterministic local vectors when it does not; there is no separate embedding model or endpoint configuration. Assistant retrieval and deterministic fallbacks continue to work when an LLM is absent."
  }
  ,
  ...[
    {
      id: "how-to-create-story",
      title: "How to create a Story",
      aliases: ["create a story", "create story", "new story", "add a story", "add story", "write a story", "how to create story", "story creation"],
      where: "Stories (left navigation) in the project",
      prerequisite: "The signed-in user needs the permission to create Stories in the project.",
      steps: [
        "Open **Stories** in the left navigation of the project.",
        "Select **Create Story**. The **Create Story** dialog opens.",
        "Enter the **Story Title** (name the outcome, for example \"Reset a forgotten password\").",
        "Set **Priority**, **Status** and, if the Story belongs to a delivery cycle, **Sprint**.",
        "Write the **Description**: the user, the intended outcome and the business value.",
        "Add **Acceptance Criteria**, one observable check per line, for example \"Given a valid account, when I sign in, then my workspace opens.\"",
        "Optionally open **Planning and ownership** to add labels, **Release Version** and target dates, and **Related work and references** to link external IDs.",
        "Select **Create Story** to save it."
      ],
      result: "The Story appears in Stories and the Backlog. Link Test Cases to it later so coverage and traceability can be measured. A Story with no linked Test Case shows as uncovered."
    },
    {
      id: "how-to-create-test-case",
      title: "How to create a Test Case",
      aliases: ["create a test case", "create test case", "new test case", "add a test case", "add test case", "write a test case", "test case creation"],
      where: "Cases (left navigation) in the project and application",
      prerequisite: "Choose the application the Test Case belongs to and make sure you can create Test Cases.",
      steps: [
        "Open **Cases** in the left navigation.",
        "Pick the module the case belongs to, then select **Create test case** (the button also appears on each module row).",
        "Enter a clear title that states the behavior being verified.",
        "Add the steps. Give every step an action and an expected result; use parameters (for example @t.name) where the data should come from a dataset.",
        "Link the Story or acceptance criteria the case verifies so traceability stays complete.",
        "Select **Create test case** to save it."
      ],
      result: "The Test Case appears in the module, ready to add to a Test Suite or run. Mark it for automation later from Test Automation."
    },
    {
      id: "how-to-create-run",
      title: "How to create and start a Test Run",
      aliases: ["create a run", "create run", "start a run", "new run", "create a test run", "create test run", "start a test run", "start test run", "run test cases", "execute test cases", "create manual run"],
      where: "Test Suites or Cases (left navigation)",
      prerequisite: "Test Cases to run, and an Environment when the run needs one.",
      steps: [
        "Open **Test Suites** (to run a whole suite) or **Cases** (to run selected cases).",
        "Select **Create run**. The **Create run** dialog opens.",
        "Choose the run type: **Create Manual Run** for human-led execution, or a Local, Remote or AI Smart Run when those are available.",
        "Select the Environment, configuration (browser or device) and, if needed, the dataset rows and the Release, Sprint or Build the run belongs to.",
        "Confirm the Test Cases in scope.",
        "Create the run, then open it from **Test Runs** to record or review each result."
      ],
      result: "The run snapshots its Test Cases and execution context so its results stay reproducible. Failed results can be reported as Defects directly from the run."
    },
    {
      id: "how-to-report-defect",
      title: "How to report a Defect",
      aliases: ["report a defect", "report defect", "report a bug", "report bug", "log a defect", "log a bug", "raise a defect", "create a defect", "create a bug", "file a bug"],
      where: "A failed run result, or the Defects area",
      prerequisite: "Permission to create Defects. Check for an existing duplicate first.",
      steps: [
        "From the failed result in a run (or from Defects), select **Report Defect**. **Report Defect using AI** drafts the fields from the failure evidence.",
        "Review the duplicate suggestions before creating a new Defect.",
        "Enter the title and description: what you did, what you expected and what happened.",
        "Set the severity and priority, and add environment, build and release details.",
        "Attach evidence such as screenshots, logs or the failing run result.",
        "Select **Report Defect** to save it."
      ],
      result: "The Defect is linked to the impacted Test Cases, suites and Stories, which feed triage and the defect breakdown."
    },
    {
      id: "how-to-build-automation",
      title: "How to build automation from a manual Test Case",
      aliases: ["build automation", "automate a test case", "automate test case", "automation build agent", "convert manual to automation", "create automation", "build agent"],
      where: "Test Automation (left navigation), then the automation case's Build tab",
      prerequisite: "A saved manual Test Case with clear steps and expected results, an application URL or Environment, and a configured LLM.",
      steps: [
        "Open **Test Automation** and select or create the automation case linked to the manual Test Case.",
        "Open the **Build** tab and choose **Automation Build Agent**.",
        "Choose the Environment and any test data the steps need.",
        "Add **Additional guidance** when the steps need context, for example sign-in details or which control to use.",
        "Start the build and watch **Build activity**. If the agent asks a question, answer it with one of the offered options and build again.",
        "Review the generated sections and the **Agent decisions** the agent recorded.",
        "Run the saved case in Test Engine. Only a passing run verifies the automation."
      ],
      result: "Generated sections stay unverified drafts until a Test Engine run passes."
    }
    ,
    {
      id: "how-to-create-user",
      title: "How to create a user and give them access to a project",
      aliases: ["create a user", "create user", "add a user", "add user", "new user", "invite a user", "add a member", "add member", "give access", "give them access", "grant access", "create a member", "provision a user"],
      where: "People (workspace administration), then Projects",
      prerequisite: "Workspace administration access with permission to manage users. The People area is only visible when administration is enabled for you.",
      steps: [
        "Open **People** from the workspace administration navigation and make sure the **Users** view is selected.",
        "Select **Create user**. The **Create user** dialog opens.",
        "Enter the **Name** and the **Email** of the person.",
        "Choose their **Role**. The role decides what they can see and do.",
        "Enter an **Initial password** and repeat it in **Confirm password**; it must meet the password policy shown in the dialog.",
        "Select **Create user**.",
        "To give the user a project, open **Projects**, select the project and, in its members section, choose the user from **Select user** and a role from **Select role**, then select **Add member**."
      ],
      result: "The user can sign in with the email and initial password and sees the projects they were added to. We recommend asking them to change the initial password after the first sign-in."
    },
    {
      id: "how-to-create-role",
      title: "How to create a role with the right permissions",
      aliases: ["create a role", "create role", "new role", "add a role", "custom role", "role with only", "view stories permission", "give a role permission", "role permissions", "workspace role"],
      where: "People, Roles view",
      prerequisite: "Permission to manage roles.",
      steps: [
        "Open **People** and switch to the **Roles** view.",
        "Select **Create role**.",
        "Enter the **Role name**, for example \"Audit Reviewer\".",
        "In the permission matrix tick only the abilities the role needs. For a role that only views Stories, tick **View Stories** in the Product management group and nothing else. Group headings show how many of their abilities are selected.",
        "Save the role."
      ],
      result: "The role appears in the role catalog and can be chosen when you create a user or add a project member. Open a role later to review or change its permissions. A role grants only what you ticked; features switched off for the workspace stay hidden even with the permission."
    },
    {
      id: "how-to-create-project",
      title: "How to create a project",
      aliases: ["create a project", "create project", "new project", "add a project", "set up a project", "start a project"],
      where: "Projects",
      prerequisite: "Permission to create projects.",
      steps: [
        "Open **Projects**, or select **Create project** from the project switcher.",
        "Select **Create Project**. The **Create Project** dialog opens.",
        "Enter the **Project name**, for example \"Q4 Data Pipeline Refactor\".",
        "Choose the **Project type**.",
        "Describe the goals and scope in **Description**, and optionally choose project attachments.",
        "Create the project."
      ],
      result: "The project opens with its own workspace. Add people from its members section, then create Stories, Test Cases and Environments in it. Ask HelloTest answers from the project you have selected."
    },
    {
      id: "how-to-plan-sprint",
      title: "How to plan a Sprint and put Stories into it",
      aliases: ["plan a sprint", "create a sprint", "create sprint", "new sprint", "add a sprint", "sprint planning", "put stories into a sprint", "add stories to a sprint", "assign stories to sprint"],
      where: "Sprints in the left navigation (also available from Backlog)",
      prerequisite: "Permission to create Sprints.",
      steps: [
        "Open **Sprints** in the left navigation.",
        "Select **Create sprint**. The sprint dialog opens.",
        "Enter the **Sprint name**, for example \"Sprint 26.12.5\".",
        "Choose the **Duration**, or set the **Start date** and **End date** yourself.",
        "Describe the **Sprint goal**, and optionally choose the **Release for this Sprint** and add labels or links.",
        "Save the Sprint.",
        "Open **Stories** or **Backlog** and set the **Sprint** of each Story that belongs to it, or create Stories directly inside the Sprint."
      ],
      result: "The Sprint shows its Stories by status. Close the Sprint from its retrospective when the work is done. A Sprint's Stories are what the Sprint Automator workflow reads."
    },
    {
      id: "how-to-create-release",
      title: "How to create a Release",
      aliases: ["create a release", "create release", "new release", "add a release", "plan a release", "release planning", "fix version"],
      where: "Releases in the left navigation",
      prerequisite: "Permission to create Releases, and the Sprints or Stories you want to include.",
      steps: [
        "Open **Releases** in the left navigation.",
        "Select **Create release**. The release dialog opens.",
        "Enter the **Release name** and the **Fix Version**, for example 2026.08.",
        "Set the **Release plan date** and the **Release target date**.",
        "Describe the release outcome and go-live intent in **Release description**, and add an **External link** if one exists.",
        "Choose **Sprints for this Release**. Selecting a Sprint carries its complete Story scope.",
        "Use **Add direct Stories** to search for and add individual Stories that are not in a selected Sprint.",
        "Save the Release."
      ],
      result: "The Release lists its Sprints and Stories, and Runs can be associated with it so readiness can be reviewed by version. Release notes are available from the Release once it exists."
    },
    {
      id: "how-to-use-sprint-automator",
      title: "How to use the Sprint Automator workflow",
      aliases: ["use the sprint automator", "run the sprint automator", "sprint automator", "sprint automator workflow", "automate a sprint", "before running the sprint automator", "sprint automator prerequisites", "what do i need before running"],
      where: "Agentic Studio, Workflows, Sprint Automator",
      prerequisite: "The Sprint exists and its Stories have a description and acceptance criteria. An active, project-compatible LLM integration is available. For automation you need a Test Environment (with username and password variables when the application requires sign-in) or a fallback Start URL for the web application, and a Test Data Set when the cases need data.",
      steps: [
        "Select the project and the application in the workspace.",
        "Open **Agentic Studio**, then **Workflows**, and choose **Sprint Automator**. The template creates ten connected steps.",
        "In the **Sprint Automator setup** panel choose the **Sprint**; you can search by name or ID.",
        "Choose a compatible model, the number of cases per Story (one complete Test Case per Story by default), the authoring format and any generation guidance.",
        "Choose a Test Environment for the web cases, or enter a fallback Start URL, and select the Test Data Set for the Automation Engineer step when the cases need data.",
        "Select **Check readiness** and resolve what it lists before you start.",
        "Start the run and watch each step in the run inspector.",
        "When it finishes, use **Review per-case results** on the final node to open the saved cases, the automation outcomes and any missing inputs.",
        "Review the saved Test Cases. They are saved automatically as **Draft** with **Review pending**; accept them when they are correct."
      ],
      result: "Generated automation is an unverified draft until a Test Engine run passes. A case that lacks an application context, test data or a protected input records the exact gap and the workflow continues with the next case. A Sprint can contain at most 100 Stories per run."
    },
    {
      id: "how-to-use-ask-hellotest",
      title: "How to use Ask HelloTest and what you can ask",
      aliases: ["use ask hellotest", "what can i ask", "kinds of questions", "what questions can i ask", "how to ask", "ask hellotest questions", "chatbot questions"],
      where: "The Ask HelloTest assistant in the project",
      prerequisite: "An active LLM integration for the project.",
      steps: [
        "Open **Ask HelloTest** in the project and application you want to ask about.",
        "Choose an active LLM from the model selector, and choose the sources to use (All project sources by default) or add context.",
        "Type the question and press Enter.",
        "Read the answer. Select a source number to open its evidence, and open **Evidence information** to see limits and gaps."
      ],
      result: "Product guidance, such as how to create a Story or use the Sprint Automator, is answered as numbered steps. Project facts and insights, such as defect breakdown, automation coverage or Sprint health, are answered with an exact table or chart and a short explanation. Lists of records, such as which runs failed recently, are answered as a table. Ask for a format when you want one: as a table, as bullets, as a pie chart, as a stacked chart or in plain text. Every statement cites evidence; when the sources cannot support an answer, the assistant says what is missing."
    }
  ].map(({ where, prerequisite, steps, result, ...section }) => ({
    ...section,
    kind: "how_to",
    // Written as a numbered procedure so the answer can present it as steps in the same order.
    content: [`Where: ${where}.`, `Before you start: ${prerequisite}`, ...steps.map((step, index) => `${index + 1}. ${step}`), `Result: ${result}`].join("\n")
  }))
]);

const STOP_WORDS = new Set(["a", "an", "and", "are", "can", "do", "for", "from", "how", "i", "in", "is", "it", "me", "of", "on", "or", "the", "this", "to", "use", "what", "where", "with"]);
const TOKEN_ALIASES = Object.freeze({
  chatbot: ["assistant", "ask", "grounded"],
  defect: ["bug", "triage"],
  defects: ["bug", "triage"],
  issue: ["bug"],
  requirements: ["story", "acceptance"],
  requirement: ["story", "acceptance"],
  cases: ["test", "case"],
  execution: ["run", "result"],
  executions: ["run", "result"],
  repo: ["repository"],
  ai: ["llm", "assistant"]
});

const tokenize = (value) => String(value || "").toLowerCase().match(/[a-z0-9][a-z0-9_.-]{1,48}/g) || [];

const queryTerms = (value) => {
  const terms = tokenize(value).filter((term) => !STOP_WORDS.has(term));
  return [...new Set(terms.flatMap((term) => [term, ...(TOKEN_ALIASES[term] || [])]))];
};

const rankProductHelpSections = (query, limit = 6) => {
  const normalizedQuery = String(query || "").trim().toLowerCase();
  const terms = queryTerms(normalizedQuery);
  if (!normalizedQuery || !terms.length) return [];
  return PRODUCT_HELP_SECTIONS.map((section) => {
    const searchable = `${section.title} ${section.aliases.join(" ")} ${section.content}`.toLowerCase();
    const searchableTerms = new Set(tokenize(searchable));
    const matchedTerms = terms.filter((term) => searchableTerms.has(term) || searchable.includes(term));
    const exactAlias = section.aliases.some((alias) => normalizedQuery.includes(alias.toLowerCase()));
    const titleMatch = terms.some((term) => section.title.toLowerCase().includes(term));
    const score = Math.min(1, (matchedTerms.length / terms.length) * 0.68 + (exactAlias ? 0.24 : 0) + (titleMatch ? 0.08 : 0));
    return { ...section, relevance: Number(score.toFixed(6)) };
  }).filter((section) => section.relevance >= 0.08)
    .sort((left, right) => right.relevance - left.relevance || left.title.localeCompare(right.title))
    .slice(0, Math.max(1, Math.min(10, Number(limit) || 6)));
};

module.exports = {
  PRODUCT_HELP_SECTIONS,
  PRODUCT_HELP_VERSION,
  rankProductHelpSections
};
