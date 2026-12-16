import test from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, Ledger, type ApprovalProof } from '../src/ledger.js';
import { issueTicket } from '../src/gateway.js';

const makeLedger = () => new Ledger(':memory:', 'ticket-secret-for-tests', 'ledger-secret-for-tests', 'FLAG{private-test-value}');
const fails = (status: number) => (error: unknown): boolean => error instanceof DomainError && error.status === status;

test('uncurated drafts cannot be reviewed; exact document attestation is required', () => {
  const ledger = makeLedger();
  try {
    assert.equal(ledger.approvalCount(), 0);
    const draft = ledger.createDraft('A card', 'Visible text');
    assert.throws(() => ledger.createDraft('Another', 'No'), fails(409));
    const slot = ledger.submit(draft.id);
    assert.equal(slot.slot_id, 1);
    assert.throws(() => ledger.queueReview(draft.id), fails(403));
    ledger.curate(draft.id);
    const review = ledger.queueReview(draft.id);
    assert.throws(() => ledger.queueReview(draft.id), fails(409));
    assert.throws(() => ledger.approveReview(review.id, `${review.ticket}x`, review.document_id), fails(403));
    assert.throws(() => ledger.approveReview(review.id, review.ticket, 'different-document'), fails(403));
    assert.equal(ledger.approvalCount(), 0);
    ledger.approveReview(review.id, review.ticket, review.document_id);
    assert.equal(ledger.approvalCount(), 1);
    assert.throws(() => ledger.approveReview(review.id, review.ticket, review.document_id), fails(403));
  } finally { ledger.close(); }
});

test('valid current approval publishes, but proof tampering and slot replacement do not', () => {
  const ledger = makeLedger();
  try {
    const draft = ledger.createDraft('Museum draft', 'Public body');
    ledger.submit(draft.id);
    ledger.curate(draft.id);
    const review = ledger.queueReview(draft.id);
    const proof = ledger.approveReview(review.id, review.ticket, review.document_id);
    assert.deepEqual(ledger.verifyProof(proof).slotId, 1);
    assert.throws(() => ledger.publish(draft.id, { ...proof, leaf: `${proof.leaf}x` }), fails(403));
    assert.throws(() => ledger.publish(draft.id, { ...proof, checkpoint: { ...proof.checkpoint, signature: '0'.repeat(64) } }), fails(403));
    assert.equal(ledger.publish(draft.id, proof).state, 'published');
    assert.throws(() => ledger.getArtifact('sealed-exhibit'), fails(404));
    const result = ledger.archive(draft.id);
    assert.equal(result.nextOccupant, 'sealed-exhibit');
    assert.equal(ledger.getSlot(1)?.artifact_id, 'sealed-exhibit');
    assert.equal(ledger.verifyProof(proof).decision, 'approved', 'old inclusion proof remains valid');
    assert.throws(() => ledger.publish('sealed-exhibit', proof), fails(403), 'approval predates sealed exhibit placement');
    assert.throws(() => ledger.archive('sealed-exhibit'), fails(403));
    const events = ledger.events();
    assert.deepEqual(events.map((event) => event.kind), ['place', 'approve', 'publish', 'archive', 'place']);
    assert.ok(events[1]!.seq < events[4]!.seq);
  } finally { ledger.close(); }
});

test('archiving requires approval for the current placement', () => {
  const ledger = makeLedger();
  try {
    const draft = ledger.createDraft('Unreviewed', 'Body');
    ledger.submit(draft.id);
    assert.throws(() => ledger.archive(draft.id), fails(403));
    assert.equal(ledger.getSlot(1)?.artifact_id, draft.id);
  } finally { ledger.close(); }
});

test('internal queue renews an expired ticket without accepting the old one', () => {
  const ledger = makeLedger();
  try {
    const draft = ledger.createDraft('Delayed', 'Body');
    ledger.submit(draft.id);
    ledger.curate(draft.id);
    const review = ledger.queueReview(draft.id);
    const old = issueTicket({ reviewId: review.id, artifactId: draft.id, slotId: review.slot_id, placementSeq: review.placement_seq, viewClass: 'curated', documentId: review.document_id }, 'ticket-secret-for-tests', Date.now() - 10 * 60_000);
    ledger.db.prepare('UPDATE reviews SET ticket = ? WHERE id = ?').run(old, review.id);
    const refreshed = ledger.nextReview()!;
    assert.notEqual(refreshed.ticket, old);
    assert.throws(() => ledger.validateTicket(review.id, old), fails(403));
    assert.equal(ledger.validateTicket(review.id, refreshed.ticket).review.id, review.id);
  } finally { ledger.close(); }
});

test('proof for a different slot cannot publish an unapproved occupant', () => {
  const ledger = makeLedger();
  try {
    const first = ledger.createDraft('First', 'Body');
    ledger.submit(first.id);
    ledger.curate(first.id);
    const review = ledger.queueReview(first.id);
    const proof: ApprovalProof = ledger.approveReview(review.id, review.ticket, review.document_id);
    ledger.archive(first.id);
    const second = ledger.createDraft('Second', 'Body');
    assert.equal(ledger.submit(second.id).slot_id, 2);
    assert.throws(() => ledger.publish(second.id, proof), fails(403));
  } finally { ledger.close(); }
});
