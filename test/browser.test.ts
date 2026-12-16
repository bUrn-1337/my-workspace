import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture, testConfig } from './support.js';
import { runOneReview } from '../src/reviewer.js';

test('reviewer accepts the exact viewer document and rejects a navigated frame', async () => {
  const app = await fixture();
  try {
    const draft = app.ledger.createDraft('A reviewed card', 'Visible card body');
    app.ledger.submit(draft.id);
    app.ledger.curate(draft.id);
    const review = app.ledger.queueReview(draft.id);
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const target = new URL(`/reviews/${review.id}`, app.base);
      target.searchParams.set('ticket', review.ticket);
      await page.goto(target.toString());
      const completion = { type: 'display-complete', artifactId: draft.id, reviewId: review.id, documentId: review.document_id };
      await page.evaluate((value) => window.postMessage(value, location.origin), completion);
      await page.waitForTimeout(100);
      assert.equal(await page.locator('html').getAttribute('data-review-ready'), null, 'the parent window is not the paired frame');
      await page.frameLocator('#viewer').locator('#complete').evaluate((_, value) => {
        window.parent.postMessage(value, location.origin);
      }, { ...completion, documentId: 'wrong-document' });
      await page.waitForTimeout(100);
      assert.equal(await page.locator('html').getAttribute('data-review-ready'), null, 'the paired frame must name the loaded document');
      await page.locator('#viewer').evaluate((frame, id) => { (frame as HTMLIFrameElement).src = `/previews/${id}`; }, draft.id);
      await page.frameLocator('#viewer').locator('h1').waitFor();
      await page.frameLocator('#viewer').locator('h1').evaluate((_, value) => {
        window.parent.postMessage(value, location.origin);
      }, { type: 'display-complete', artifactId: draft.id, reviewId: review.id, documentId: review.document_id });
      await page.waitForTimeout(100);
      assert.equal(await page.locator('html').getAttribute('data-review-ready'), null);
    } finally { await browser.close(); }
    assert.equal(app.ledger.approvalCount(), 0);
    assert.equal(await runOneReview(app.base, testConfig.workerSecret), review.id);
    assert.equal(app.ledger.approvalCount(), 1);
    const proof = app.ledger.getProof(review.id);
    assert.equal(app.ledger.publish(draft.id, proof).state, 'published');
  } finally { await app.close(); }
});
