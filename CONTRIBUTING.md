# Contributing to Line Call Club

For a bug, include a short reproduction using sample data and the result you expected. For a feature, describe the task a captain or player is trying to complete. Discuss schema, authorization and architecture changes before implementing them.

1. Fork the project and create a branch from main. Use Node.js 24 and `npm ci`.
2. Follow the [local setup](README.md#try-a-season-locally) and the [repository guidelines](AGENTS.md). Use fictional data. Leave live provider credentials unset.
3. Add tests for the change. Cover cross-team access for mutations and use PGlite for database invariants.
4. Run the local checks.

```bash
npm run lint
npx next typegen
npx tsc --noEmit
npm test
npm run build
npm run test:runtime
```

The runtime suite uses Firefox. For changes to navigation, forms or motion, also check Safari on a dedicated desktop, then run `npm run test:chrome`.

The required `Verify app` check includes the checks above and Chrome. Firefox and Chrome run in parallel, and each test suite is split over two runners by file. Files run side by side and the slowest one sets the pace, so start a new file in `test/runtime/` for a new area instead of growing one. Safari reports separately on pull requests and once a day on `main`, so a queue for a Mac won't hold up a merge. When a pull request's Safari job never got a Mac, use the dedicated desktop below before merging changes to navigation, forms or motion.

Open a pull request with the problem, the change and how you verified it. For UI changes, include a phone-sized screenshot using sample data. Report [security issues privately](SECURITY.md).

## Safari on a dedicated desktop

Safari opens visible windows and can interrupt the person using the Mac. The driver refuses to launch without explicit permission for that run. Never export the permission in a shell profile. On a Mac set aside for testing, enable WebDriver once with `safaridriver --enable` and restart Safari. After a fresh build, run `LINECALL_SAFARI_DESKTOP=1 npm run test:safari`. Append `-- first-paint` for a focused check.

### T3 handoff

1. Find the reachable **Mac mini** with `t3_environment_links` and match the project by its Git remote using `t3_project_list`. Use `orchestrator_capabilities` and `delegate_task` with that environment and project. Only delegate trusted changes. Never send credentials, environment files or local databases.
2. For a clean pushed branch, give the worker its branch and full SHA. For unpublished work, choose a commit available on both machines (normally `git rev-parse origin/main`). Review `git status --short`, then run `node scripts/safari-patch.mjs <base-sha> [new-file ...]` from the root. It prints a binary-capable patch to stdout and the expected tree and summary to stderr. It includes staged and unstaged tracked changes. Name each relevant untracked file individually. Inspect the patch for unrelated or sensitive material before passing it verbatim to the worker with the base and tree IDs. If it won't fit, use a pushed revision when authorized.
3. Tell the worker to use a fresh isolated checkout on the mini at that exact commit. For a patch, apply it with `git apply --index --binary` and compare `git write-tree` to the expected tree. Stop on mismatch. Never reuse a previous build. Run `npm ci`, `npm run build` and the Safari command above without live provider credentials. Return the tested revision or tree, command, results and failures. Clean up only that run's files and processes.
4. Check the result still matches the local changes. A missing mini or a failed handoff means Safari is unverified until a hosted Safari run passes on the same revision. The npm command itself runs locally and never initiates a network connection to the mini.

## Licensing

Only submit work you have the right to share. Contributions are accepted under [AGPL-3.0-only](LICENSE). You keep your copyright. Identify any third-party material and include required notices. Discuss licensing with the maintainer before submitting work that needs different terms.
