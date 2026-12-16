import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { inclusionPath, merkleRoot, signCheckpoint, verifyCheckpoint, verifyInclusion } from './merkle.js';
import { issueTicket, verifyTicket, type ReviewTicket } from './gateway.js';
import { coversPublication, type PublicationPolicy } from './publication-policy.js';

export class DomainError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

type ArtifactState = 'draft' | 'submitted' | 'reserved' | 'published' | 'archived';
export interface Artifact { id: string; owner: string; title: string; body: string; state: ArtifactState; curated: number; is_sealed: number; created_at: number; }
export interface Slot { slot_id: number; artifact_id: string | null; placement_seq: number | null; }
export interface Review { id: string; artifact_id: string; slot_id: number; placement_seq: number; document_id: string; ticket: string; state: 'queued' | 'approved'; created_at: number; }
export interface Event { seq: number; kind: 'place' | 'archive' | 'approve' | 'publish'; slot_id: number; artifact_id: string | null; review_id: string | null; created_at: number; }
export interface ApprovalLeaf { kind: 'approve'; slotId: number; reviewId: string; eventSeq: number; decision: 'approved'; }
export interface ApprovalProof { leaf: string; leafIndex: number; path: string[]; checkpoint: { leafCount: number; rootHash: string; signature: string }; }

interface LeafRow { leaf_index: number; event_seq: number; slot_id: number; review_id: string; payload_json: string; }
interface CheckpointRow { leaf_count: number; root_hash: string; signature: string; }

export class Ledger {
  readonly db: DatabaseSync;

  constructor(path: string, private readonly ticketSecret: string, private readonly ledgerSecret: string, flag: string, private readonly publicationPolicy: PublicationPolicy = 'current-placement') {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
        state TEXT NOT NULL, curated INTEGER NOT NULL DEFAULT 0, is_sealed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS slots (
        slot_id INTEGER PRIMARY KEY, artifact_id TEXT UNIQUE REFERENCES artifacts(id), placement_seq INTEGER
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, slot_id INTEGER NOT NULL,
        artifact_id TEXT REFERENCES artifacts(id), review_id TEXT, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(id), slot_id INTEGER NOT NULL,
        placement_seq INTEGER NOT NULL, document_id TEXT NOT NULL, ticket TEXT NOT NULL,
        state TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS approval_leaves (
        leaf_index INTEGER PRIMARY KEY, event_seq INTEGER NOT NULL UNIQUE REFERENCES events(seq),
        slot_id INTEGER NOT NULL, review_id TEXT NOT NULL UNIQUE REFERENCES reviews(id), payload_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        leaf_count INTEGER PRIMARY KEY, root_hash TEXT NOT NULL, signature TEXT NOT NULL, created_at INTEGER NOT NULL
      );
    `);
    const existing = this.db.prepare('SELECT id FROM artifacts WHERE is_sealed = 1 LIMIT 1').get();
    if (!existing) {
      this.db.prepare('INSERT INTO artifacts VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run('sealed-exhibit', 'museum', 'Sealed Exhibit', flag, 'reserved', 0, 1, 0);
    }
  }

  close(): void { this.db.close(); }

  private tx<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = work(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  private artifact(id: string): Artifact {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id) as unknown as Artifact | undefined;
    if (!row) throw new DomainError(404, 'artifact not found');
    return row;
  }

  private slotForArtifact(id: string): Slot {
    const row = this.db.prepare('SELECT * FROM slots WHERE artifact_id = ?').get(id) as unknown as Slot | undefined;
    if (!row || row.placement_seq === null) throw new DomainError(409, 'artifact is not placed');
    return row;
  }

  getArtifact(id: string): Omit<Artifact, 'body'> & { body?: string } {
    const artifact = this.artifact(id);
    if (artifact.is_sealed && artifact.state !== 'published') throw new DomainError(404, 'artifact not found');
    return artifact;
  }

  getInternalArtifact(id: string): Artifact { return this.artifact(id); }
  getSlot(id: number): Slot | undefined { return this.db.prepare('SELECT * FROM slots WHERE slot_id = ?').get(id) as unknown as Slot | undefined; }

  createDraft(title: string, body: string): Artifact {
    if (!title.trim() || title.length > 120 || body.length > 2000) throw new DomainError(400, 'invalid draft');
    return this.tx(() => {
      const active = this.db.prepare("SELECT id FROM artifacts WHERE owner = 'player' AND state != 'archived' LIMIT 1").get();
      if (active) throw new DomainError(409, 'one active draft is allowed');
      const artifact: Artifact = { id: randomUUID(), owner: 'player', title, body, state: 'draft', curated: 0, is_sealed: 0, created_at: Date.now() };
      this.db.prepare('INSERT INTO artifacts VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(artifact.id, artifact.owner, artifact.title, artifact.body, artifact.state, 0, 0, artifact.created_at);
      return artifact;
    });
  }

  private appendEvent(kind: Event['kind'], slotId: number, artifactId: string | null, reviewId: string | null = null): number {
    const result = this.db.prepare('INSERT INTO events (kind, slot_id, artifact_id, review_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(kind, slotId, artifactId, reviewId, Date.now());
    return Number(result.lastInsertRowid);
  }

  private place(artifactId: string, slotId: number): Slot {
    const seq = this.appendEvent('place', slotId, artifactId);
    this.db.prepare('INSERT INTO slots (slot_id, artifact_id, placement_seq) VALUES (?, ?, ?) ON CONFLICT(slot_id) DO UPDATE SET artifact_id = excluded.artifact_id, placement_seq = excluded.placement_seq')
      .run(slotId, artifactId, seq);
    return { slot_id: slotId, artifact_id: artifactId, placement_seq: seq };
  }

  submit(id: string): Slot {
    return this.tx(() => {
      const artifact = this.artifact(id);
      if (artifact.owner !== 'player' || artifact.state !== 'draft') throw new DomainError(409, 'draft cannot be submitted');
      this.db.prepare("UPDATE artifacts SET state = 'submitted' WHERE id = ?").run(id);
      const rows = this.db.prepare('SELECT slot_id, artifact_id FROM slots ORDER BY slot_id').all() as unknown as Array<Pick<Slot, 'slot_id' | 'artifact_id'>>;
      let slotId = 1;
      while (rows.some((row) => row.slot_id === slotId && row.artifact_id !== null)) slotId++;
      return this.place(id, slotId);
    });
  }

  curate(id: string): void {
    this.tx(() => {
      const artifact = this.artifact(id);
      if (artifact.state !== 'submitted' || artifact.is_sealed) throw new DomainError(409, 'artifact is not eligible');
      this.slotForArtifact(id);
      this.db.prepare('UPDATE artifacts SET curated = 1 WHERE id = ?').run(id);
    });
  }

  queueReview(id: string): Review {
    return this.tx(() => {
      const artifact = this.artifact(id);
      if (artifact.state !== 'submitted' || artifact.curated !== 1) throw new DomainError(403, 'artifact is not curated');
      const slot = this.slotForArtifact(id);
      const duplicate = this.db.prepare('SELECT id FROM reviews WHERE artifact_id = ? AND placement_seq = ? LIMIT 1').get(id, slot.placement_seq);
      if (duplicate) throw new DomainError(409, 'review already requested');
      const reviewId = randomUUID();
      const documentId = randomUUID();
      const ticket = issueTicket({ reviewId, artifactId: id, slotId: slot.slot_id, placementSeq: slot.placement_seq!, viewClass: 'curated', documentId }, this.ticketSecret);
      const review: Review = { id: reviewId, artifact_id: id, slot_id: slot.slot_id, placement_seq: slot.placement_seq!, document_id: documentId, ticket, state: 'queued', created_at: Date.now() };
      this.db.prepare('INSERT INTO reviews VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(review.id, review.artifact_id, review.slot_id, review.placement_seq, review.document_id, review.ticket, review.state, review.created_at);
      return review;
    });
  }

  getReview(id: string): Review {
    const row = this.db.prepare('SELECT * FROM reviews WHERE id = ?').get(id) as unknown as Review | undefined;
    if (!row) throw new DomainError(404, 'review not found');
    return row;
  }

  nextReview(): Review | undefined {
    return this.tx(() => {
      const review = this.db.prepare("SELECT * FROM reviews WHERE state = 'queued' ORDER BY created_at, id LIMIT 1").get() as unknown as Review | undefined;
      if (!review) return undefined;
      if (verifyTicket(review.ticket, this.ticketSecret)) return review;
      const ticket = issueTicket({ reviewId: review.id, artifactId: review.artifact_id, slotId: review.slot_id, placementSeq: review.placement_seq, viewClass: 'curated', documentId: review.document_id }, this.ticketSecret);
      this.db.prepare('UPDATE reviews SET ticket = ? WHERE id = ?').run(ticket, review.id);
      return { ...review, ticket };
    });
  }

  validateTicket(reviewId: string, token: string): { review: Review; ticket: ReviewTicket; artifact: Artifact } {
    const review = this.getReview(reviewId);
    const ticket = verifyTicket(token, this.ticketSecret);
    if (!ticket || token !== review.ticket || review.state !== 'queued' || ticket.reviewId !== review.id || ticket.artifactId !== review.artifact_id || ticket.slotId !== review.slot_id || ticket.placementSeq !== review.placement_seq || ticket.documentId !== review.document_id) throw new DomainError(403, 'invalid review ticket');
    const artifact = this.artifact(review.artifact_id);
    const slot = this.slotForArtifact(artifact.id);
    if (artifact.state !== 'submitted' || artifact.curated !== 1 || slot.slot_id !== review.slot_id || slot.placement_seq !== review.placement_seq) throw new DomainError(403, 'review placement changed');
    return { review, ticket, artifact };
  }

  approveReview(id: string, token: string, documentId: string): ApprovalProof {
    return this.tx(() => {
      const { review } = this.validateTicket(id, token);
      if (documentId !== review.document_id) throw new DomainError(403, 'wrong review document');
      const eventSeq = this.appendEvent('approve', review.slot_id, review.artifact_id, review.id);
      const leaf: ApprovalLeaf = { kind: 'approve', slotId: review.slot_id, reviewId: id, eventSeq, decision: 'approved' };
      const payload = JSON.stringify(leaf);
      const leafIndex = Number((this.db.prepare('SELECT COUNT(*) AS n FROM approval_leaves').get() as { n: number }).n);
      this.db.prepare('INSERT INTO approval_leaves VALUES (?, ?, ?, ?, ?)').run(leafIndex, eventSeq, review.slot_id, id, payload);
      this.db.prepare("UPDATE reviews SET state = 'approved' WHERE id = ?").run(id);
      const leaves = this.allLeaves();
      const root = merkleRoot(leaves);
      const signature = signCheckpoint(leaves.length, root, this.ledgerSecret);
      this.db.prepare('INSERT INTO checkpoints VALUES (?, ?, ?, ?)').run(leaves.length, root, signature, Date.now());
      return this.proofForIndex(leafIndex, leaves);
    });
  }

  private allLeaves(count?: number): string[] {
    const rows = this.db.prepare('SELECT payload_json FROM approval_leaves ORDER BY leaf_index').all() as Array<{ payload_json: string }>;
    return rows.slice(0, count).map((row) => row.payload_json);
  }

  private proofForIndex(index: number, leaves: string[]): ApprovalProof {
    const checkpoint = this.db.prepare('SELECT * FROM checkpoints WHERE leaf_count = ?').get(leaves.length) as unknown as CheckpointRow;
    return { leaf: leaves[index]!, leafIndex: index, path: inclusionPath(leaves, index), checkpoint: { leafCount: checkpoint.leaf_count, rootHash: checkpoint.root_hash, signature: checkpoint.signature } };
  }

  getProof(reviewId: string): ApprovalProof {
    const review = this.getReview(reviewId);
    if (review.state !== 'approved') throw new DomainError(409, 'review not approved');
    const row = this.db.prepare('SELECT * FROM approval_leaves WHERE review_id = ?').get(reviewId) as unknown as LeafRow;
    return this.proofForIndex(row.leaf_index, this.allLeaves(row.leaf_index + 1));
  }

  verifyProof(value: unknown): ApprovalLeaf {
    if (typeof value !== 'object' || value === null) throw new DomainError(400, 'invalid proof');
    const proof = value as ApprovalProof;
    if (typeof proof.leaf !== 'string' || !Number.isSafeInteger(proof.leafIndex) || !Array.isArray(proof.path) || proof.path.some((part) => typeof part !== 'string') || !proof.checkpoint || !Number.isSafeInteger(proof.checkpoint.leafCount) || typeof proof.checkpoint.rootHash !== 'string' || typeof proof.checkpoint.signature !== 'string') throw new DomainError(400, 'invalid proof');
    const storedCheckpoint = this.db.prepare('SELECT * FROM checkpoints WHERE leaf_count = ?').get(proof.checkpoint.leafCount) as unknown as CheckpointRow | undefined;
    if (!storedCheckpoint || storedCheckpoint.root_hash !== proof.checkpoint.rootHash || storedCheckpoint.signature !== proof.checkpoint.signature || !verifyCheckpoint(proof.checkpoint.leafCount, proof.checkpoint.rootHash, proof.checkpoint.signature, this.ledgerSecret) || !verifyInclusion(proof.leaf, proof.leafIndex, proof.checkpoint.leafCount, proof.path, proof.checkpoint.rootHash)) throw new DomainError(403, 'proof verification failed');
    const storedLeaf = this.db.prepare('SELECT * FROM approval_leaves WHERE leaf_index = ?').get(proof.leafIndex) as unknown as LeafRow | undefined;
    if (!storedLeaf || storedLeaf.payload_json !== proof.leaf) throw new DomainError(403, 'proof leaf is not recorded');
    const leaf = JSON.parse(proof.leaf) as ApprovalLeaf;
    const review = this.getReview(leaf.reviewId);
    if (leaf.kind !== 'approve' || leaf.decision !== 'approved' || leaf.slotId !== storedLeaf.slot_id || leaf.eventSeq !== storedLeaf.event_seq || leaf.reviewId !== storedLeaf.review_id || review.state !== 'approved') throw new DomainError(403, 'approval leaf is invalid');
    return leaf;
  }

  private currentApproval(slot: Slot): boolean {
    const row = this.db.prepare("SELECT l.event_seq FROM approval_leaves l JOIN reviews r ON r.id = l.review_id WHERE l.slot_id = ? AND l.event_seq > ? AND r.state = 'approved' ORDER BY l.event_seq DESC LIMIT 1")
      .get(slot.slot_id, slot.placement_seq) as { event_seq: number } | undefined;
    return Boolean(row);
  }

  archive(id: string): { archivedId: string; nextOccupant: string | null; slotId: number } {
    return this.tx(() => {
      const artifact = this.artifact(id);
      if (artifact.owner !== 'player' || !['submitted', 'published'].includes(artifact.state)) throw new DomainError(403, 'artifact cannot be archived');
      const slot = this.slotForArtifact(id);
      if (!this.currentApproval(slot)) throw new DomainError(403, 'current placement is not approved');
      this.appendEvent('archive', slot.slot_id, id);
      this.db.prepare("UPDATE artifacts SET state = 'archived' WHERE id = ?").run(id);
      this.db.prepare('UPDATE slots SET artifact_id = NULL, placement_seq = NULL WHERE slot_id = ?').run(slot.slot_id);
      const reserved = this.db.prepare("SELECT id FROM artifacts WHERE state = 'reserved' ORDER BY created_at, id LIMIT 1").get() as { id: string } | undefined;
      if (reserved) {
        this.db.prepare("UPDATE artifacts SET state = 'submitted' WHERE id = ?").run(reserved.id);
        this.place(reserved.id, slot.slot_id);
      }
      return { archivedId: id, nextOccupant: reserved?.id ?? null, slotId: slot.slot_id };
    });
  }

  publish(id: string, proof: unknown): Artifact {
    return this.tx(() => {
      const leaf = this.verifyProof(proof);
      const artifact = this.artifact(id);
      if (artifact.state !== 'submitted') throw new DomainError(409, 'artifact cannot be published');
      const slot = this.slotForArtifact(id);
      if (!coversPublication(leaf, { slotId: slot.slot_id, placementSeq: slot.placement_seq! }, this.publicationPolicy)) throw new DomainError(403, 'approval does not cover current placement');
      this.db.prepare("UPDATE artifacts SET state = 'published' WHERE id = ?").run(id);
      this.appendEvent('publish', slot.slot_id, id, leaf.reviewId);
      return { ...artifact, state: 'published' };
    });
  }

  events(): Event[] {
    return this.db.prepare('SELECT * FROM events ORDER BY seq').all() as unknown as Event[];
  }

  approvalCount(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM approval_leaves').get() as { n: number }).n);
  }
}
