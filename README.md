# The Exhibit Window — development build

This repository retains the intended baseline and has opt-in development profiles for publication binding and preview-path interpretation. Read [SPEC.md](SPEC.md) before changing the review or ledger rules.

## Requirements

- Node.js 24 or newer and npm
- Playwright Chromium for the browser test and reviewer worker
- Docker with Compose only if running the containerized services

## Local setup

```sh
npm ci
npx playwright install chromium-headless-shell
cp .env.example .env
# Replace each secret and FLAG in .env before using the server.
npm run check
```

For local server development, run `npm run dev`; it loads `.env`. In another terminal, run `node --env-file=.env dist/reviewer.js` after `npm run build` to process review jobs. The test suite supplies isolated in-memory secrets and databases and does not need `.env`.

## Container setup

Create `.env` from `.env.example`, provide long independent secrets and a flag, then run:

```sh
docker compose up --build
```

The app listens on port 3000 from a small runtime image. The separate reviewer image contains pinned Playwright Chromium and polls the internal queue. Each team should receive an isolated app and database. The example Compose file is for one local instance.

## Baseline workflow

1. Create a draft with `POST /api/drafts` and submit it with `POST /api/artifacts/:id/submit`.
2. An internal curator authorizes review with `POST /internal/artifacts/:id/curate` and the `X-Curator-Secret` header.
3. Request review with `POST /api/artifacts/:id/reviews`. The reviewer worker obtains the ticket through its private queue, views the exact document, and submits an internal attestation.
4. Obtain the proof at `GET /api/reviews/:id/proof` and submit it as `{ "proof": ... }` to `POST /api/artifacts/:id/publish`.
5. Archiving an approved player artifact synchronously reassigns its slot to the reserved sealed exhibit. The earlier proof remains valid as a Merkle proof but fails current-placement authorization.

The curator and worker credentials are distinct. The public API does not reveal review tickets. Under the baseline policy, it does not reveal the sealed exhibit body.

## Development policy profiles

`PUBLICATION_POLICY=current-placement` (the default) enforces the baseline rule that approval follows the latest placement. `PUBLICATION_POLICY=slot-witness` selects the first, isolated challenge fault in `src/publication-policy.ts`: the publisher accepts a verified approval for a slot regardless of a later placement. The gateway and browser review flow remain unchanged. Set the variable in `.env` to exercise this profile locally; the development switch should be removed from the eventual player release.

`GATEWAY_POLICY=strict` (the default) applies one decode-and-normalize order to both the gateway and renderer. `GATEWAY_POLICY=legacy-order` validates raw segments of a virtual gallery selector before the renderer decodes and normalizes them. The `GET /curated-previews/:id?selector=...` route exercises this policy; it still requires curator eligibility and does not issue a review ticket. Both policy variables can be set independently in `.env`.

`src/review-binding-policy.ts` is a standalone policy model with `strict-artifact` and `frame-nonce` modes for controlled tests. Its `REVIEW_BINDING_POLICY` reader is not wired into the live review page. The running app continues to require the original viewer document and the curator gate for review tickets.

## Checks

`npm run check` compiles TypeScript and runs unit, HTTP integration, and Playwright browser tests. `npm run test:unit` and `npm run test:browser` run smaller subsets.

The tests cover ticket and checkpoint authentication, Merkle paths, review eligibility, exact-document attestation, HTML escaping, stale approval rejection after compaction, and sealed-content non-disclosure.
