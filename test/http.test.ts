import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, testConfig } from './support.js';

test('HTTP workflow enforces curator, worker, proof, and publication policies', async () => {
  const app = await fixture();
  try {
    const created = await app.request('/api/drafts', 'POST', { title: '<script>bad</script>', body: 'Safe text' });
    assert.equal(created.status, 201);
    const id = created.result.id as string;
    const preview = await fetch(`${app.base}/previews/${id}`);
    assert.equal(preview.status, 200);
    assert.match(await preview.text(), /&lt;script&gt;bad&lt;\/script&gt;/);
    assert.equal((await app.request(`/api/artifacts/${id}/submit`, 'POST')).status, 200);
    assert.equal((await app.request('/api/artifacts/sealed-exhibit')).status, 404);
    assert.equal((await app.request('/api/artifacts/sealed-exhibit/publish', 'POST', { proof: {} })).status, 400);
    for (const route of ['/reviews/sealed-exhibit?ticket=invalid', '/viewers/sealed-exhibit?ticket=invalid']) {
      const denied = await fetch(`${app.base}${route}`);
      assert.equal(denied.status, 404);
      assert.ok(!(await denied.text()).includes(testConfig.flag));
    }
    assert.equal((await app.request(`/api/artifacts/${id}/reviews`, 'POST')).status, 403);
    assert.equal((await app.request(`/internal/artifacts/${id}/curate`, 'POST')).status, 403);
    assert.equal((await app.request(`/internal/artifacts/${id}/curate`, 'POST', undefined, { 'x-curator-secret': testConfig.curatorSecret })).status, 200);
    const queued = await app.request(`/api/artifacts/${id}/reviews`, 'POST');
    assert.equal(queued.status, 202);
    const reviewId = queued.result.reviewId as string;
    assert.equal((await app.request('/internal/reviews/next')).status, 403);
    const next = await app.request('/internal/reviews/next', 'GET', undefined, { 'x-worker-secret': testConfig.workerSecret });
    assert.equal(next.result.id, reviewId);
    const ticket = next.result.ticket as string;
    const documentId = next.result.document_id as string;
    assert.equal((await fetch(`${app.base}/reviews/${reviewId}?ticket=broken`)).status, 403);
    assert.equal((await app.request(`/internal/reviews/${reviewId}/approve`, 'POST', { ticket, documentId: 'wrong' }, { 'x-worker-secret': testConfig.workerSecret })).status, 403);
    assert.equal((await app.request(`/internal/reviews/${reviewId}/approve`, 'POST', { ticket, documentId }, { 'x-worker-secret': testConfig.workerSecret })).status, 200);
    const proof = await app.request(`/api/reviews/${reviewId}/proof`);
    assert.equal(proof.status, 200);
    assert.equal((await app.request(`/api/artifacts/${id}/publish`, 'POST', { proof: { ...proof.result, leaf: 'wrong' } })).status, 403);
    assert.equal((await app.request(`/api/artifacts/${id}/publish`, 'POST', { proof: proof.result })).status, 200);
    assert.equal((await app.request(`/api/artifacts/${id}/archive`, 'POST')).status, 200);
    assert.equal((await app.request('/api/artifacts/sealed-exhibit/publish', 'POST', { proof: proof.result })).status, 403);
    assert.equal((await app.request('/api/artifacts/sealed-exhibit')).status, 404);
    const events = await app.request('/api/events');
    assert.deepEqual(events.result.map((event: { kind: string }) => event.kind), ['place', 'approve', 'publish', 'archive', 'place']);
    assert.ok(!JSON.stringify(events.result).includes('FLAG{'));
  } finally { await app.close(); }
});
