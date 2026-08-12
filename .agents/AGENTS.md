# AGENTS.md — Project Rules for The Hope Tarot Chat Backend

## First Step for Any Agent

**Before writing any code, read [PROJECT_CONTEXT.md](.agents/PROJECT_CONTEXT.md)**. It contains the complete architecture, data flow, file map, API endpoints, database schema, and conventions.

Also read [CLAUDE.md](CLAUDE.md) for critical gotchas and guardrails.

## Rules

### Deployment
- **Backend**: `npx vercel --prod` from the repo root. Git push does NOT deploy.
- **Shopify Theme**: `npx shopify theme push --theme 144215343217 --allow-live` from `shopify-theme/`. Use `--only` to push specific files.
- **Supabase DDL**: Paste SQL into Supabase SQL Editor manually. The service key cannot run DDL.

### Code Style
- ESM everywhere (`import`/`export`). Package type is `"module"`.
- Never log PII — always use `maskPhone()` from `lib/phone.js`.
- All post-response background work MUST use `runAfterResponse()` from `lib/background.js`.
- Theme files use `tht-` prefix. Do not modify base Dwell theme files unless necessary.

### Testing
- No unit test framework. Verify with `node --check <file>` for syntax.
- Test API changes with `node -e "fetch(...)"` scripts or `test-pipeline.mjs`.
- Verify DB writes by querying Supabase directly.

### Guardrails
- Do NOT change the 0–100 scoring logic (`scoring*.js`) or rate limiting without explicit approval.
- Do NOT change the safety gate categories (`lib/safety.js`) without explicit approval.
- WhatsApp template variables must be single-line and non-empty (AiSensy requirement).
- Never put API keys in the Shopify theme. The theme only knows the public endpoint URL.
