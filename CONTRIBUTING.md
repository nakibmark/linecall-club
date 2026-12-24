# Contributing to Line Call Club

For a bug, include a short reproduction using sample data and the result you expected. For a feature, describe the task a captain or player is trying to complete. Discuss schema, authorization and architecture changes before implementing them.

1. Fork the project and create a branch from main. Use Node.js 24 and `npm ci`.
2. Follow the [local setup](README.md#try-a-season-locally) and the [repository guidelines](AGENTS.md). Use fictional data. Leave live provider credentials unset.
3. Add tests for the change. Cover cross-team access for mutations and use PGlite for database invariants.
4. Run the same checks as CI.

```bash
npm run lint
npx next typegen
npx tsc --noEmit
npm test
npm run build
npm run test:runtime
```

That last one uses Firefox. For a change to navigation, forms or motion, also run `npm run test:chrome`, and `npm run test:safari` if you have a Mac.

Open a pull request with the problem, the change and how you verified it. For UI changes, include a phone-sized screenshot using sample data. Report [security issues privately](SECURITY.md).

## Licensing

Only submit work you have the right to share. Contributions are accepted under [AGPL-3.0-only](LICENSE). You keep your copyright. Identify any third-party material and include required notices. Discuss licensing with the maintainer before submitting work that needs different terms.
