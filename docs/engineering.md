# Which commit did the agent actually start from?

A developer task records a base commit for later verification. If the source branch advances between reading HEAD and creating the checkout, starting from HEAD again can include changes that the agent never made. The bridge passes the recorded commit to Git when creating the worktree.

Run these tests from the repository root on Windows with Git and Node 24.

~~~powershell
npm.cmd ci
npm.cmd test -- tests/integration/worktree-manager.test.ts
npm.cmd test -- tests/integration/task-manager.test.ts
~~~

The first suite makes an empty commit in a disposable repository precisely after the initial read. The source HEAD must move while the task HEAD stays at the captured commit. It then exercises two independent handoffs, switching a checkout to a different branch and detaching it. Both lookup and cleanup must refuse the changed checkout, preserve the file bytes and leave the source working tree clean. The existing dirty-worktree check still applies on the expected branch.

The task suite uses simulated agents, real Git worktrees, local validation commands and synthetic output. It covers restart, failed validation, unapproved changes and a reviewer writing to the checkout. It does not sign into an agent service or establish that a particular CLI installation is ready.

## Recovery

If ownership changes, stop the task. Inspect the branch, HEAD and working tree before deciding how to preserve work. Keep the checkout for a human handoff. Cleanup removes only a clean checkout on its expected task branch. It leaves the branch available. The checks assume a trusted machine and do not lock out a concurrent manual Git operation.

[Worktree manager](../src/git/worktree-manager.ts) · [Integration tests](../tests/integration/worktree-manager.test.ts)

[Baseline df82c4c](https://github.com/dassin-alan/local-agent-orchestrator/tree/df82c4cf287f5ec6114827cf4d501d7075557074) · AI assistance was used for this change and its tests.
