import test from 'node:test';
import assert from 'node:assert/strict';
import { inclusionPath, merkleRoot, signCheckpoint, verifyCheckpoint, verifyInclusion } from '../src/merkle.js';
import { issueTicket, verifyTicket } from '../src/gateway.js';

test('inclusion paths verify for non-power-of-two trees and reject altered leaves', () => {
  for (let size = 1; size <= 9; size++) {
    const leaves = Array.from({ length: size }, (_, index) => JSON.stringify({ index, value: `leaf-${index}` }));
    const root = merkleRoot(leaves);
    for (let index = 0; index < size; index++) {
      const path = inclusionPath(leaves, index);
      assert.equal(verifyInclusion(leaves[index]!, index, size, path, root), true);
      assert.equal(verifyInclusion(`${leaves[index]}x`, index, size, path, root), false);
      assert.equal(verifyInclusion(leaves[index]!, index, size, [...path, root], root), false);
    }
  }
});

test('checkpoint and ticket authentication reject tampering and expiry', () => {
  const signature = signCheckpoint(1, 'a'.repeat(64), 'checkpoint-secret');
  assert.equal(verifyCheckpoint(1, 'a'.repeat(64), signature, 'checkpoint-secret'), true);
  assert.equal(verifyCheckpoint(2, 'a'.repeat(64), signature, 'checkpoint-secret'), false);
  const ticket = issueTicket({ reviewId: 'review', artifactId: 'artifact', slotId: 1, placementSeq: 7, viewClass: 'curated', documentId: 'document' }, 'ticket-secret', 1_000);
  assert.equal(verifyTicket(ticket, 'ticket-secret', 2_000)?.documentId, 'document');
  assert.equal(verifyTicket(ticket, 'ticket-secret', 1_000 + 5 * 60_000), null);
  assert.equal(verifyTicket(`${ticket}x`, 'ticket-secret', 2_000), null);
});
