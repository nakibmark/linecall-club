# 0016. Keep local test artifacts bounded

**Accepted**

## Context

Abandoned test runs and benchmark copies left large disposable databases and build trees on both development Macs. Some old worktrees also contained edits absent from merged branches.

## Options

Agent instructions alone cannot handle crashes. A system-wide service would need broader access. Use a per-user LaunchAgent and the system Python 3 from the Mac developer tools.

## Decision

Install explicitly from the main checkout with `npm run housekeeping:install`. Each install copies a fixed version to the user's Application Support folder and restarts a 72-hour report window. Switching branches does not replace the installed code. The job runs at 03:15 local time while logged in, with a lock shared by manual invocations.

- `npm run housekeeping:status` always previews. `npm run housekeeping:clean` applies the nightly policy only after the report window. Each sweep allows 50 items and 5 GiB of logical file sizes. Larger scratchpads and over-budget items are logged.
- A test child needs an hour of runtime, a stale registration, parent PID 1, a known executable and an open file in that run before SIGTERM. No force kills. Normal test cleanup remains the keeper's job.
- Recognized abandoned test runs and registered experiments expire after a day. Named test failure PNGs expire after 30 days. Personal browser profiles and arbitrary temp folders are outside scope.
- Only known generated artifacts in idle Line Call Club Claude scratchpads (48 hours) and ancillary worktrees (72 hours) qualify. Never remove entire agent scratchpads. After seven days a clean secondary worktree can be removed only with no untracked or ignored files and HEAD contained in local origin/main. No force, branch deletion or network fetch.
- Open files, recent changes, credentials and ownership uncertainty can prevent cleanup. Preserve source, patches, results and credentials outside disposable directories. Avoid long-lived processes in disposable directories.

## Consequences

Use `npm run housekeeping:experiment -- /absolute/path/to/benchmark` for a **disposable** working directory. Its working directory and TMPDIR are temporary. Export results elsewhere before exit. Normal completion or failure cleans up immediately. Interrupted runs can be reclaimed later. Never put real data or credentials there. Reinstall dependencies with `npm ci` to resume a cleaned worktree.

Check `~/Library/Application Support/linecall-club/housekeeping/history.log` for reports and removals and `errors.log` for failures. History rotates at 1 MiB. Stop with `launchctl bootout gui/$(id -u)/club.linecall.housekeeping` and remove `~/Library/LaunchAgents/club.linecall.housekeeping.plist` to prevent reloading. Run the policy tests with `/usr/bin/python3 -I -B test/housekeeping_test.py`.
