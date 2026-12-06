# How HelloTest measures quality insights

Use this guide to interpret the numbers the assistant and the dashboards report.

Defect breakdown: defects counted by severity and status, and by priority when asked. Every defect in the project is counted once.

Automation coverage: two measures.
- Test Cases by automation status: automation ready, not automated, or incomplete.
- Stories by automation coverage: automated when at least one linked Test Case is automation ready; manual only when linked cases exist but none is automation ready; no test cases when no Test Case is linked.

Story coverage: a Story is covered when at least one Test Case is linked to it, and not covered otherwise. Coverage shows traceability, not test quality or pass rate.

Test Case traceability: a Test Case is linked to a Story or not linked to a Story.

Sprint health: the Stories of each Sprint by status, with Stories that have no Sprint shown separately. Read it with the open defects and the recent run results to judge readiness.

Run health: Test Runs by status, and over time by day for the last complete days.

Notes: a count is a signal and should be read with its underlying records. A list of records the assistant shows may be a page of a larger set; totals come from the exact calculation, not from the page.
