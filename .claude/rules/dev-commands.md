# Dev Commands

## Running the Project
Always use npm scripts from package.json. Never use `npx` for project commands.

```bash
npm run dev      # Start dev server (http://localhost:3000, bound to 127.0.0.1 only)
npm run build    # Production build
npm run start    # Start production server
npm run lint     # Run ESLint
```

## Checks
```bash
npx tsc --noEmit                      # Type check
npm run lint                          # ESLint
node scripts/check-sdk-dispatch.mjs   # Every registry endpoint mapped to a typed SDK method (or raw)
node scripts/check-sdk-first.mjs      # SDK-first payloads, proxy error classification, server/browser engine parity
node scripts/check-no-bypass.mjs      # Only the SDK reaches deAPI (server + browser mode); browser-credentials policy
node scripts/check-csrf.mjs           # Request gate: local only, no cross-site writes, webhook receiver exempt
node scripts/check-config.mjs         # DEAPI_API_TOKEN / DEAPI_API_URL never written to data/config.json
node scripts/leak-check.mjs --all     # Secrets / private data scan (also runs as the pre-commit hook)
```
The `check-*` scripts are plain node scripts, not npm scripts. `@deapi/sdk` comes from npm; never
commit a local `file:` path for it (the leak-check hook blocks it).

## Dev Server Management
Use the `/dev-server` slash command for server lifecycle:
- `/dev-server start` — kill existing + start fresh
- `/dev-server stop` — kill server + free port
- `/dev-server restart` — same as start
- `/dev-server clean` — delete `.next/` cache + start fresh
- `/dev-server status` — check if running

## Troubleshooting
- If port 3000 is busy: use `/dev-server start` (auto-kills existing)
- If build fails with stale cache: use `/dev-server clean`
- If `@next/swc` version mismatch: run `npm install` to sync dependencies

## Rules
- Never use `npx next dev` — always `npm run dev` (it binds to 127.0.0.1; never bind 0.0.0.0 outside Docker)
- Never use `npx next build` — always `npm run build`
- Use consistent path format in commands (forward slashes on Windows in bash)
