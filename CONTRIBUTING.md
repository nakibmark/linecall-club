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

The runtime suite uses Firefox. For changes to navigation, forms or motion, also run `npm run test:chrome` and, on a Mac, `npm run test:safari`.

The required `Verify app` check includes the checks above and Chrome. Firefox and Chrome run in parallel, and each test suite is split over two runners by file. Files run side by side and the slowest one sets the pace, so start a new file in `test/runtime/` for a new area instead of growing one. Safari reports separately on pull requests and once a day on `main`, so a queue for a Mac won't hold up a merge. When a pull request's Safari job never got a Mac, run `npm run test:safari` on yours before merging changes to navigation, forms or motion.

Open a pull request with the problem, the change and how you verified it. For UI changes, include a phone-sized screenshot using sample data. Report [security issues privately](SECURITY.md).

## Licensing

Only submit work you have the right to share. Contributions are accepted under [AGPL-3.0-only](LICENSE). You keep your copyright. Identify any third-party material and include required notices. Discuss licensing with the maintainer before submitting work that needs different terms.
