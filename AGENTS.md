# Notes for coding agents

- Release Watch is owned by dCommunity. Runtime is Bun, with no package dependencies.
- Run `bun test ./server.test.ts` before and after any change.
- Never add API keys, a route that lets visitors write, or a retry around a paid call.
- Never close a release unless tests, production and health agree on one revision. Read only, always.
