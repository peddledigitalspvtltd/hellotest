# How to create a Test Run and report a Defect

Use this guide to execute Test Cases and record what failed.

Where: Test Suites or Cases to start a run, Test Runs to record results, Report Defect to log a failure.
Before you start: have Test Cases to run and, when the run needs one, an Environment.

Steps to create a Test Run:
1. Open **Test Suites** to run a whole suite, or **Cases** to run selected cases.
2. Select **Create run**. The **Create run** dialog opens.
3. Choose the run type. **Create Manual Run** is human-led execution; Local, Remote and AI Smart Run appear when available.
4. Choose the Environment, the configuration (browser or device) and any dataset rows. Associate the Release, Sprint or Build if the run belongs to one.
5. Confirm the Test Cases in scope and create the run.
6. Open the run from **Test Runs** and record each result as passed, failed, blocked or skipped.

Steps to report a Defect:
1. From a failed result in the run, or from Defects, select **Report Defect**. **Report Defect using AI** drafts the fields from the failure evidence.
2. Review the duplicate suggestions before creating a new Defect.
3. Enter the title and description: what you did, what you expected and what happened.
4. Set severity and priority and add environment, build and release details.
5. Attach evidence such as screenshots or logs.
6. Select **Report Defect** to save it.

Result: the run snapshots its cases and context so results stay reproducible. The Defect is linked to the impacted Test Cases and Stories and feeds the defect breakdown.
