export type ReviewBindingPolicy = 'strict-artifact' | 'frame-nonce';

export interface ReviewCompletionEvidence {
  trustedOrigin: string;
  messageOrigin: string;
  pairedSource: boolean;
  sessionNonce: string;
  presentedNonce: string;
  loadedArtifactId: string;
  currentArtifactId: string | null;
  messageArtifactId: string;
}

/** A standalone policy model. The live review page retains its strict checks. */
export function acceptsReviewCompletion(evidence: ReviewCompletionEvidence, policy: ReviewBindingPolicy): boolean {
  if (!evidence.pairedSource || evidence.messageOrigin !== evidence.trustedOrigin) return false;
  if (!evidence.sessionNonce || evidence.presentedNonce !== evidence.sessionNonce) return false;
  if (policy === 'strict-artifact') {
    return evidence.currentArtifactId === evidence.loadedArtifactId && evidence.messageArtifactId === evidence.loadedArtifactId;
  }
  return true;
}

export function reviewBindingPolicyFromEnv(env: NodeJS.ProcessEnv = process.env): ReviewBindingPolicy {
  const value = env.REVIEW_BINDING_POLICY ?? 'strict-artifact';
  if (value !== 'strict-artifact' && value !== 'frame-nonce') throw new Error('REVIEW_BINDING_POLICY must be strict-artifact or frame-nonce');
  return value;
}
