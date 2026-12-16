/** The baseline binds an approval to the placement it followed. */
export type PublicationPolicy = 'current-placement' | 'slot-witness';

export interface ApprovalScope {
  slotId: number;
  eventSeq: number;
}

export interface PlacementScope {
  slotId: number;
  placementSeq: number;
}

/** Runs only after the ledger has authenticated the approval proof. */
export function coversPublication(
  approval: ApprovalScope,
  placement: PlacementScope,
  policy: PublicationPolicy
): boolean {
  if (approval.slotId !== placement.slotId) return false;
  if (policy === 'current-placement') return approval.eventSeq > placement.placementSeq;
  return true;
}
