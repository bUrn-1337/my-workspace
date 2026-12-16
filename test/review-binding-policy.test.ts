import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsReviewCompletion, reviewBindingPolicyFromEnv, type ReviewCompletionEvidence } from '../src/review-binding-policy.js';

const matching: ReviewCompletionEvidence = {
  trustedOrigin: 'https://museum.test',
  messageOrigin: 'https://museum.test',
  pairedSource: true,
  sessionNonce: 'test-session-nonce',
  presentedNonce: 'test-session-nonce',
  loadedArtifactId: 'card-a',
  currentArtifactId: 'card-a',
  messageArtifactId: 'card-a'
};

test('strict binding requires the originally loaded artifact', () => {
  assert.equal(acceptsReviewCompletion(matching, 'strict-artifact'), true);
  assert.equal(acceptsReviewCompletion({ ...matching, currentArtifactId: 'card-b' }, 'strict-artifact'), false);
  assert.equal(acceptsReviewCompletion({ ...matching, messageArtifactId: 'card-b' }, 'strict-artifact'), false);
});

test('standalone frame-nonce model retains origin, nonce, and source guards', () => {
  const changedDocument = { ...matching, currentArtifactId: 'card-b', messageArtifactId: 'card-b' };
  assert.equal(acceptsReviewCompletion(changedDocument, 'frame-nonce'), true);
  for (const evidence of [
    { ...changedDocument, messageOrigin: 'https://untrusted.test' },
    { ...changedDocument, presentedNonce: 'wrong' },
    { ...changedDocument, sessionNonce: '' },
    { ...changedDocument, pairedSource: false }
  ]) {
    assert.equal(acceptsReviewCompletion(evidence, 'frame-nonce'), false);
  }
});

test('policy model defaults to strict and rejects unknown mode', () => {
  assert.equal(reviewBindingPolicyFromEnv({}), 'strict-artifact');
  assert.equal(reviewBindingPolicyFromEnv({ REVIEW_BINDING_POLICY: 'frame-nonce' }), 'frame-nonce');
  assert.throws(() => reviewBindingPolicyFromEnv({ REVIEW_BINDING_POLICY: 'unknown' }));
});
