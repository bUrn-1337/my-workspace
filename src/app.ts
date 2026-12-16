import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { URL } from 'node:url';
import type { Config } from './config.js';
import { Ledger, DomainError } from './ledger.js';
import { previewHtml, reviewHtml, viewerHtml } from './html.js';
import { resolvePreviewPath } from './gateway-policy.js';

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(value));
}

function html(res: ServerResponse, status: number, value: string, nonce?: string): void {
  const script = nonce ? `'nonce-${nonce}'` : "'none'";
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': `default-src 'none'; script-src ${script}; frame-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'`
  });
  res.end(value);
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const part = Buffer.from(chunk);
    total += part.length;
    if (total > 32_768) throw new DomainError(413, 'request body too large');
    chunks.push(part);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value as Record<string, unknown>;
  } catch {
    throw new DomainError(400, 'invalid JSON body');
  }
}

function authenticated(received: string | string[] | undefined, expected: string): boolean {
  if (typeof received !== 'string') return false;
  const left = Buffer.from(received);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function requireInternal(req: IncomingMessage, expected: string, header: string): void {
  if (!authenticated(req.headers[header], expected)) throw new DomainError(403, 'internal credential required');
}

function idMatch(path: string, pattern: RegExp): string | null { return pattern.exec(path)?.[1] ?? null; }

export function createApp(ledger: Ledger, config: Config): Server {
  return createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const path = url.pathname;
      if (method === 'GET' && path === '/health') return json(res, 200, { ok: true });
      if (method === 'GET' && path === '/') return html(res, 200, '<!doctype html><html lang="en"><meta charset="utf-8"><title>The Exhibit Window</title><h1>The Exhibit Window</h1><p>See SPEC.md for the baseline API.</p></html>');

      if (method === 'POST' && path === '/api/drafts') {
        const input = await body(req);
        if (typeof input.title !== 'string' || typeof input.body !== 'string') throw new DomainError(400, 'title and body must be strings');
        const artifact = ledger.createDraft(input.title, input.body);
        return json(res, 201, { id: artifact.id, state: artifact.state });
      }

      const artifactId = idMatch(path, /^\/api\/artifacts\/([^/]+)$/);
      if (method === 'GET' && artifactId) return json(res, 200, ledger.getArtifact(artifactId));

      const submitId = idMatch(path, /^\/api\/artifacts\/([^/]+)\/submit$/);
      if (method === 'POST' && submitId) return json(res, 200, ledger.submit(submitId));

      const curateId = idMatch(path, /^\/internal\/artifacts\/([^/]+)\/curate$/);
      if (method === 'POST' && curateId) {
        requireInternal(req, config.curatorSecret, 'x-curator-secret');
        ledger.curate(curateId);
        return json(res, 200, { curated: true });
      }

      const reviewId = idMatch(path, /^\/api\/artifacts\/([^/]+)\/reviews$/);
      if (method === 'POST' && reviewId) {
        const review = ledger.queueReview(reviewId);
        return json(res, 202, { reviewId: review.id, state: review.state });
      }

      if (method === 'GET' && path === '/internal/reviews/next') {
        requireInternal(req, config.workerSecret, 'x-worker-secret');
        const review = ledger.nextReview();
        return review ? json(res, 200, review) : json(res, 200, { review: null });
      }

      const approveId = idMatch(path, /^\/internal\/reviews\/([^/]+)\/approve$/);
      if (method === 'POST' && approveId) {
        requireInternal(req, config.workerSecret, 'x-worker-secret');
        const input = await body(req);
        if (typeof input.ticket !== 'string' || typeof input.documentId !== 'string') throw new DomainError(400, 'ticket and documentId required');
        return json(res, 200, ledger.approveReview(approveId, input.ticket, input.documentId));
      }

      const proofId = idMatch(path, /^\/api\/reviews\/([^/]+)\/proof$/);
      if (method === 'GET' && proofId) return json(res, 200, ledger.getProof(proofId));

      const publishId = idMatch(path, /^\/api\/artifacts\/([^/]+)\/publish$/);
      if (method === 'POST' && publishId) {
        const input = await body(req);
        const artifact = ledger.publish(publishId, input.proof);
        return json(res, 200, { id: artifact.id, state: artifact.state, title: artifact.title, body: artifact.body });
      }

      const archiveId = idMatch(path, /^\/api\/artifacts\/([^/]+)\/archive$/);
      if (method === 'POST' && archiveId) return json(res, 200, ledger.archive(archiveId));

      if (method === 'GET' && path === '/api/events') return json(res, 200, ledger.events());

      const curatedPreviewId = idMatch(path, /^\/curated-previews\/([^/]+)$/);
      if (method === 'GET' && curatedPreviewId) {
        const selector = url.searchParams.get('selector');
        if (selector === null) throw new DomainError(400, 'preview selector required');
        const resolution = resolvePreviewPath(selector, config.gatewayPolicy);
        if (!resolution) throw new DomainError(400, 'invalid preview selector');
        if (resolution.validated.artifactId !== curatedPreviewId || resolution.rendered.artifactId !== curatedPreviewId || resolution.validated.view !== 'curated') throw new DomainError(403, 'preview selector is not authorized');
        const artifact = ledger.getArtifact(curatedPreviewId);
        if (artifact.owner !== 'player' || artifact.state !== 'submitted' || artifact.curated !== 1) throw new DomainError(403, 'artifact is not curated');
        return html(res, 200, previewHtml(artifact.title, artifact.body ?? '', resolution.rendered.view));
      }

      const previewId = idMatch(path, /^\/previews\/([^/]+)$/);
      if (method === 'GET' && previewId) {
        const artifact = ledger.getArtifact(previewId);
        if (artifact.owner !== 'player') throw new DomainError(404, 'preview not found');
        return html(res, 200, previewHtml(artifact.title, artifact.body ?? ''));
      }

      const pageReviewId = idMatch(path, /^\/reviews\/([^/]+)$/);
      if (method === 'GET' && pageReviewId) {
        const ticket = url.searchParams.get('ticket') ?? '';
        const checked = ledger.validateTicket(pageReviewId, ticket);
        const nonce = randomBytes(16).toString('base64');
        return html(res, 200, reviewHtml(checked.artifact.id, checked.review.id, checked.review.document_id, ticket, nonce), nonce);
      }

      const viewerReviewId = idMatch(path, /^\/viewers\/([^/]+)$/);
      if (method === 'GET' && viewerReviewId) {
        const ticket = url.searchParams.get('ticket') ?? '';
        const checked = ledger.validateTicket(viewerReviewId, ticket);
        const nonce = randomBytes(16).toString('base64');
        return html(res, 200, viewerHtml(checked.artifact.title, checked.artifact.body, checked.artifact.id, checked.review.id, checked.review.document_id, nonce), nonce);
      }

      return json(res, 404, { error: 'not found' });
    } catch (error) {
      if (error instanceof DomainError) return json(res, error.status, { error: error.message });
      console.error(error);
      return json(res, 500, { error: 'internal error' });
    }
  });
}
