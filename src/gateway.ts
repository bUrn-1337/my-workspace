import { createHmac, timingSafeEqual } from 'node:crypto';

export type ViewClass = 'curated';

export interface ReviewTicket {
  version: 1;
  reviewId: string;
  artifactId: string;
  slotId: number;
  placementSeq: number;
  viewClass: ViewClass;
  documentId: string;
  issuedAt: number;
  expiresAt: number;
}

function mac(input: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(input).digest();
}

export function issueTicket(claims: Omit<ReviewTicket, 'version' | 'issuedAt' | 'expiresAt'>, secret: string, now = Date.now()): string {
  const ticket: ReviewTicket = { version: 1, ...claims, issuedAt: now, expiresAt: now + 5 * 60_000 };
  const body = Buffer.from(JSON.stringify(ticket)).toString('base64url');
  return `${body}.${mac(body, secret).toString('base64url')}`;
}

export function verifyTicket(token: string, secret: string, now = Date.now()): ReviewTicket | null {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const received = Buffer.from(parts[1], 'base64url');
  const expected = mac(parts[0], secret);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  try {
    const ticket = JSON.parse(Buffer.from(parts[0], 'base64url').toString()) as ReviewTicket;
    if (ticket.version !== 1 || ticket.viewClass !== 'curated' || !ticket.reviewId || !ticket.artifactId || !ticket.documentId) return null;
    if (!Number.isSafeInteger(ticket.slotId) || !Number.isSafeInteger(ticket.placementSeq)) return null;
    if (!Number.isSafeInteger(ticket.issuedAt) || !Number.isSafeInteger(ticket.expiresAt)) return null;
    if (ticket.issuedAt > now || ticket.expiresAt <= now) return null;
    return ticket;
  } catch {
    return null;
  }
}
