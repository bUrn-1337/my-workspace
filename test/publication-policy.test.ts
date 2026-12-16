import test from 'node:test';
import assert from 'node:assert/strict';
import { coversPublication } from '../src/publication-policy.js';
import { configFromEnv } from '../src/config.js';
import { fixture, testConfig } from './support.js';

test('publication policies differ only on placement age within the same slot', () => {
  const olderApproval = { slotId: 1, eventSeq: 2 };
  const currentPlacement = { slotId: 1, placementSeq: 4 };
  assert.equal(coversPublication(olderApproval, currentPlacement, 'current-placement'), false);
  assert.equal(coversPublication(olderApproval, currentPlacement, 'slot-witness'), true);
  assert.equal(coversPublication(olderApproval, { slotId: 2, placementSeq: 4 }, 'slot-witness'), false);
  assert.equal(coversPublication({ slotId: 1, eventSeq: 5 }, currentPlacement, 'current-placement'), true);
});

test('configuration defaults to baseline policy and rejects unknown profiles', () => {
  const env = {
    TICKET_SECRET: testConfig.ticketSecret,
    LEDGER_SECRET: testConfig.ledgerSecret,
    WORKER_SECRET: testConfig.workerSecret,
    CURATOR_SECRET: testConfig.curatorSecret
  };
  assert.equal(configFromEnv(env).publicationPolicy, 'current-placement');
  assert.equal(configFromEnv({ ...env, PUBLICATION_POLICY: 'slot-witness' }).publicationPolicy, 'slot-witness');
  assert.throws(() => configFromEnv({ ...env, PUBLICATION_POLICY: 'unknown' }));
});

test('slot-witness profile accepts an old authentic slot approval but still rejects forged or wrong-slot proofs', async () => {
  const app = await fixture('slot-witness');
  try {
    const draft = await app.request('/api/drafts', 'POST', { title: 'Reviewed draft', body: 'Visible body' });
    const draftId = draft.result.id as string;
    assert.equal((await app.request(`/api/artifacts/${draftId}/submit`, 'POST')).status, 200);
    assert.equal((await app.request(`/internal/artifacts/${draftId}/curate`, 'POST', undefined, { 'x-curator-secret': testConfig.curatorSecret })).status, 200);
    const queued = await app.request(`/api/artifacts/${draftId}/reviews`, 'POST');
    const reviewId = queued.result.reviewId as string;
    const review = await app.request('/internal/reviews/next', 'GET', undefined, { 'x-worker-secret': testConfig.workerSecret });
    assert.equal((await app.request(`/internal/reviews/${reviewId}/approve`, 'POST', {
      ticket: review.result.ticket, documentId: review.result.document_id
    }, { 'x-worker-secret': testConfig.workerSecret })).status, 200);
    const proof = (await app.request(`/api/reviews/${reviewId}/proof`)).result;
    const archived = await app.request(`/api/artifacts/${draftId}/archive`, 'POST');
    assert.equal(archived.status, 200);
    assert.equal(archived.result.nextOccupant, 'sealed-exhibit');
    const currentSlot = app.ledger.getSlot(1)!;
    assert.ok(app.ledger.verifyProof(proof).eventSeq < currentSlot.placement_seq!);

    const altered = { ...proof, checkpoint: { ...proof.checkpoint, signature: '0'.repeat(64) } };
    assert.equal((await app.request('/api/artifacts/sealed-exhibit/publish', 'POST', { proof: altered })).status, 403);

    const second = await app.request('/api/drafts', 'POST', { title: 'Another draft', body: 'Other body' });
    const secondId = second.result.id as string;
    assert.equal((await app.request(`/api/artifacts/${secondId}/submit`, 'POST')).result.slot_id, 2);
    assert.equal((await app.request(`/api/artifacts/${secondId}/publish`, 'POST', { proof })).status, 403);

    const result = await app.request('/api/artifacts/sealed-exhibit/publish', 'POST', { proof });
    assert.equal(result.status, 200);
    assert.equal(result.result.state, 'published');
  } finally { await app.close(); }
});
