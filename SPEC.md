# The Exhibit Window — clean baseline specification

This document defines the intended application before any challenge faults are added. The baseline must remain the reference for later changes and tests.

## Actors and trust boundaries

- **Player:** one isolated team instance. May create one active draft, submit it, request previews, request review for eligible artifacts, inspect its own review proof, archive its own approved artifact, and request publication.
- **Curator:** an internal authority that marks submitted artifacts eligible for the curated review flow. Only the internal API may set this bit, using a credential distinct from the review worker's.
- **Gateway:** classifies a preview and signs a short-lived review ticket. It never signs a curated ticket for an ineligible artifact.
- **Reviewer:** a Playwright worker with a separate internal credential. It visits a review page, observes completion from the exact document named by the ticket, then attests to the server.
- **Ledger/publisher:** append-only events and approval leaves plus a mutable projection of display-slot occupancy. Proofs establish inclusion; policy establishes whether approval applies to the *current placement*.

Secrets and the sealed exhibit body are supplied through environment variables. Public routes never return the sealed body until successful authorized publication.

## Artifact and review state machines

An artifact has `state ∈ {draft, submitted, reserved, published, archived}` and a separate `curated` boolean. The player creates `draft`; `submit` moves it to `submitted`. A curator may set `curated` only while submitted. A seeded sealed artifact starts `reserved` without a slot. Compaction moves it to `submitted` when placed. Valid publication moves a submitted artifact to `published`. An approved current occupant can be archived from `submitted` or `published`, moving to `archived`.

At most one non-archived player artifact exists. A review has `state ∈ {queued, approved}`. It may be queued only for a submitted, curated artifact in its current placement, and approved only once by the reviewer. No approval leaves exist at initialization.

| Transition | Preconditions | Atomic result |
| --- | --- | --- |
| `create` | No active player artifact | New `draft`, no slot. |
| `submit` | Player artifact is `draft` | State `submitted`; allocate slot and append `place`. |
| `curate` | Internal curator; artifact is submitted and placed | Set `curated=1`. |
| `queue_review` | Submitted, curated, current placement, no review for this placement | New `queued` review and signed ticket. |
| `approve_review` | Worker credential; queued review; valid ticket; exact document ID; same current placement | Review `approved`; append `approve` event and leaf; sign checkpoint. |
| `publish` | Submitted current occupant; valid inclusion proof for this slot; approval event newer than current placement | State `published`; append `publish`. |
| `archive` | Player's submitted or published current occupant; approval newer than current placement | State `archived`; append `archive`; vacate slot and compact. |
| `compact` | Vacant slot and reserved artifact | Move oldest reserved artifact to `submitted`; append `place` and update slot. |

Every rejected transition leaves the database unchanged. No transition may silently alter or delete an event, approval leaf, or checkpoint.

## Deterministic slot rules

Display slots are positive integers. A newly submitted player draft receives the smallest free slot, or one greater than the current maximum if no slot is free. Placement and removal each append an event with a monotonically increasing `seq`. A slot row stores the current occupant and the `seq` of its most recent `place` event.

Archiving an approved occupant appends `archive`, clears the slot, and synchronously compacts. Compaction takes the oldest `reserved` artifact (`created_at`, then artifact ID), if any, and places it in the lowest empty slot. The seeded sealed exhibit is the only reserved artifact in this baseline. There is no timer, race, or background compaction. Compaction never changes immutable approval leaves.

## Database schema

| Table | Key fields | Purpose |
| --- | --- | --- |
| `artifacts` | `id`, `owner`, `title`, `body`, `state`, `curated`, `is_sealed`, `created_at` | Canonical artifact records. |
| `slots` | `slot_id`, `artifact_id`, `placement_seq` | Current display projection. |
| `events` | `seq`, `kind`, `slot_id`, `artifact_id`, `review_id`, `created_at` | Immutable placement, archive, and approval timeline. |
| `reviews` | `id`, `artifact_id`, `slot_id`, `placement_seq`, `document_id`, `ticket`, `state`, `created_at` | Queued and completed bot jobs. |
| `approval_leaves` | `leaf_index`, `event_seq`, `slot_id`, `review_id`, `payload_json` | Immutable Merkle leaves. A leaf approves a slot, not an artifact ID. |
| `checkpoints` | `leaf_count`, `root_hash`, `signature`, `created_at` | Signed Merkle roots at approval time. |

SQLite foreign keys are enabled. State-changing operations run in immediate transactions. A team gets a separate database file.

## Ticket and document binding

Gateway tickets are HMAC-SHA-256 authenticated, base64url-encoded JSON with fields:

`version`, `reviewId`, `artifactId`, `slotId`, `placementSeq`, `viewClass`, `documentId`, `issuedAt`, `expiresAt`.

Only `viewClass=curated` is reviewable. `documentId` is a fresh random identifier for one viewer document; it is not a browser-window identifier. The server checks the MAC, expiry, review state, artifact, slot, placement, and document ID. The review parent checks the message origin, source frame, review ID, artifact ID, and document ID. The worker attests only after this exact document reports completion. A different document in the same window is insufficient.

If a queued job's ticket expires while the worker is unavailable, the internal queue issues a fresh ticket with the same review and document IDs before handing out that job. A stale ticket remains invalid.

## Ledger and publication policy

Each bot approval appends `approve(slot_id, review_id)` to `events`, then an immutable approval leaf containing `kind=approve`, `slotId`, `reviewId`, `eventSeq`, and `decision=approved`. Leaf and internal node hashing use domain separation (`0x00` for a leaf, `0x01` for a parent). The checkpoint contains leaf count and Merkle root and is authenticated by the ledger secret. An inclusion proof contains the leaf, zero-based index, sibling path, and checkpoint.

A proof is valid only if its checkpoint signature and inclusion path verify, its leaf exists in this team's ledger, its review is approved, and its leaf approves the requested slot. **Validity alone does not authorize publication.** The approval event must occur after the slot's latest placement event. Replacing an occupant invalidates every earlier approval for that slot. Publication also requires the requested artifact to be the current occupant and to be submitted. Any visitor may request publication, because the proof and placement determine authorization; ownership is not a publication condition. Archiving is player-only and requires an approval valid for the current placement under the same temporal rule. A seeded sealed artifact has no approval and cannot be published or archived in the baseline.

The baseline checks these rules in the ledger layer, even if an HTTP caller supplies an old but cryptographically valid proof.

## Public and internal HTTP contract

- `POST /api/drafts` creates a draft (`title`, `body`).
- `POST /api/artifacts/:id/submit` submits and places it.
- `GET /previews/:id` displays escaped draft content without review authority.
- `GET /curated-previews/:id?selector=...` checks a challenge-local virtual gallery selector, requires a curator-eligible artifact, and displays the resolved view without granting review authority.
- `POST /api/artifacts/:id/reviews` queues a review only when curated.
- `GET /api/reviews/:id/proof` returns the owner's approved inclusion proof.
- `POST /api/artifacts/:id/publish` accepts a proof and publishes only if current-placement policy holds.
- `POST /api/artifacts/:id/archive` archives only an approved current occupant and compacts synchronously.
- `GET /api/events` exposes event order and IDs, never sealed content.
- `POST /internal/artifacts/:id/curate` requires the curator credential. `GET /internal/reviews/next` and `POST /internal/reviews/:id/approve` require the separate worker credential.
- `GET /reviews/:id?ticket=...` and `GET /viewers/:id?ticket=...` are the review browser pages. Both verify the ticket.

All public mutations use JSON. Errors return an HTTP status and a short `error` string. The default player identity is local to its isolated instance; this baseline is not a multi-tenant authentication system.

## Baseline acceptance criteria

1. An uncurated player draft cannot enter the review queue; a curator-authorized submitted draft can.
2. A wrong, expired, altered, or replayed ticket/document attestation cannot approve a review.
3. The pinned browser worker approves a valid document through the normal review page.
4. Tampered or unrelated proofs fail. A valid current-placement proof can publish its occupant.
5. An approval remains cryptographically valid after archive/compaction, but it cannot authorize the new occupant.
6. No seeded approval exists, and public routes do not disclose the sealed body.
7. Slot allocation, compaction, and tests are deterministic.

## Development profiles

The default `PUBLICATION_POLICY=current-placement` retains every baseline rule above. The separately selected `slot-witness` profile changes only the publisher's approval-scope decision: an authenticated approval for the requested slot is accepted without establishing that it followed the slot's latest placement. Proof authentication, review eligibility, exact-document attestation, and archive authorization retain the baseline checks. This profile is isolated in `src/publication-policy.ts` for incremental testing; it is not the final player-facing challenge package.

The default `GATEWAY_POLICY=strict` decodes and normalizes a virtual gallery selector before both gateway validation and renderer resolution. `GATEWAY_POLICY=legacy-order` validates its raw segments first, then lets the renderer decode and normalize them. The selector grammar starts with `/gallery/`, includes a `draft` or `curated` view, and ends with the artifact UUID; intermediate gallery folders are permitted. Literal dot segments, encoded separators, malformed encodings, and a selector for a different artifact are rejected. This profile is isolated in `src/gateway-policy.ts`. It affects curated-preview rendering only; review ticket issuance still follows the baseline curator gate.

`src/review-binding-policy.ts` provides a standalone model of strict artifact binding and frame plus nonce binding for controlled tests. The live reviewer remains on the baseline document-binding path. The model does not change review-ticket admission or publication.
