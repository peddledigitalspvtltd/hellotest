# How to use the Sprint Automator workflow

Use this guide to turn the Stories of a Sprint into reviewed Test Cases and automation in one run.

Where: Agentic Studio, Workflows, Sprint Automator.
Before you start:
- The Sprint exists and its Stories have a description and acceptance criteria.
- An active, project-compatible LLM integration is available.
- For automation you need a Test Environment or a fallback Start URL for the reviewed web application and, when the cases need data, a Test Data Set.

Steps:
1. Select the project and the application in the workspace.
2. Open **Agentic Studio**, then **Workflows**, and choose **Sprint Automator**. The template creates ten connected steps.
3. In the **Sprint Automator setup** panel choose the **Sprint**. The panel preloads permitted Sprints and you can search by name or ID.
4. Choose a compatible model, the number of cases per Story (one complete Test Case per Story by default), the authoring format and any generation guidance.
5. Choose a Test Environment for the web cases, or enter a fallback Start URL for the web application. Select the Test Data Set for the Automation Engineer step when the cases need data.
6. Select **Check readiness**. It reports missing configuration for each step; resolve what it lists before you start.
7. Start the run and watch each step in the run inspector.
8. When it finishes, use **Review per-case results** on the final node to open the saved cases, the automation outcomes and any missing inputs.
9. Review the saved Test Cases. They are saved automatically as **Draft** with **Review pending**; accept them when they are correct.

What the ten steps do: a manual Sprint trigger; read all Sprint Stories; for each Story run AI Story Assurance, then the AI Test Case Generator; for each generated Test Case run AI Test Case Quality Assurance, the AI Test Data Generator and the AI Automation Engineer; show the saved cases, outcomes and missing inputs.

Result: generated automation is an unverified draft until a Test Engine run passes. A case that lacks an application context (Test Environment or Start URL), test data or a protected input records the exact gap and the workflow continues with the next case. A Sprint can contain at most 100 Stories per run.
