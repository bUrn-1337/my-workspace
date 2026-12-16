import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import type { Review } from './ledger.js';

export async function runOneReview(baseUrl: string, workerSecret: string): Promise<string | null> {
  const headers = { 'x-worker-secret': workerSecret };
  const next = await fetch(new URL('/internal/reviews/next', baseUrl), { headers });
  if (!next.ok) throw new Error(`review queue returned ${next.status}`);
  const queued = await next.json() as Review | { review: null };
  if ('review' in queued) return null;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const target = new URL(`/reviews/${encodeURIComponent(queued.id)}`, baseUrl);
    target.searchParams.set('ticket', queued.ticket);
    const response = await page.goto(target.toString(), { waitUntil: 'load' });
    if (!response?.ok()) throw new Error(`review page returned ${response?.status()}`);
    await page.frameLocator('#viewer').locator('#complete').click();
    await page.locator('html[data-review-ready="true"]').waitFor({ timeout: 5000 });
    const approved = await fetch(new URL(`/internal/reviews/${encodeURIComponent(queued.id)}/approve`, baseUrl), {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: queued.ticket, documentId: queued.document_id })
    });
    if (!approved.ok) throw new Error(`approval returned ${approved.status}: ${await approved.text()}`);
    return queued.id;
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const baseUrl = process.env.PUBLIC_BASE_URL ?? 'http://app:3000';
  const secret = process.env.WORKER_SECRET;
  if (!secret) throw new Error('WORKER_SECRET is required');
  for (;;) {
    try { await runOneReview(baseUrl, secret); }
    catch (error) { console.error('review worker:', error); }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error) => { console.error(error); process.exitCode = 1; });
