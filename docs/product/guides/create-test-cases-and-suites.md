# How to create Test Cases and organize them into a Test Suite

Use this guide to write manual Test Cases and group them for repeatable execution.

Where: Cases and Test Suites in the left navigation.
Before you start: select the project and the application the cases belong to.

Steps to create a Test Case:
1. Open **Cases** in the left navigation.
2. Pick the module the case belongs to, then select **Create test case**. The button also appears on each module row.
3. Enter a title that states the behavior being verified.
4. Add the steps. Give every step an action and an expected result. Use parameters such as @t.name where the data should come from a dataset.
5. Link the Story or acceptance criteria that the case verifies so traceability stays complete.
6. Select **Create test case** to save it.

Steps to create a Test Suite:
1. Open **Test Suites**.
2. Select **Create Suite**.
3. Enter the **Suite name** and an optional **Description** and labels. Set suite parallel execution only if the suite should run cases in parallel.
4. Choose the Test Cases to include, using the case picker and its filters.
5. Save the suite.

Result: cases appear in their module and suites can be run together from Create run. A case with no linked Story is flagged as not traceable.
