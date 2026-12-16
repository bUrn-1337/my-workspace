import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolvePreviewPath } from '../src/gateway-policy.js';
import { configFromEnv } from '../src/config.js';
import { fixture, testConfig } from './support.js';

test('strict order resolves the same view twice; legacy order preserves a raw gateway view', () => {
  const id = randomUUID();
  const normal = `/gallery/curated/${id}`;
  const folded = `/gallery/curated/%2e%2e/draft/${id}`;
  assert.deepEqual(resolvePreviewPath(normal, 'strict'), {
    validated: { view: 'curated', artifactId: id }, rendered: { view: 'curated', artifactId: id }
  });
  assert.deepEqual(resolvePreviewPath(folded, 'strict'), {
    validated: { view: 'draft', artifactId: id }, rendered: { view: 'draft', artifactId: id }
  });
  assert.deepEqual(resolvePreviewPath(folded, 'legacy-order'), {
    validated: { view: 'curated', artifactId: id }, rendered: { view: 'draft', artifactId: id }
  });
  assert.deepEqual(resolvePreviewPath(`/gallery/draft/%2e%2e/curated/${id}`, 'legacy-order'), {
    validated: { view: 'draft', artifactId: id }, rendered: { view: 'curated', artifactId: id }
  });
  assert.equal(resolvePreviewPath(`/gallery/curated/../draft/${id}`, 'legacy-order'), null);
  assert.equal(resolvePreviewPath(`/gallery/curated/%2f/draft/${id}`, 'legacy-order'), null);
  assert.equal(resolvePreviewPath(`/gallery/curated/%zz/draft/${id}`, 'legacy-order'), null);
});

test('gateway policy defaults to strict and composes with the publication profile', () => {
  const env = {
    TICKET_SECRET: testConfig.ticketSecret,
    LEDGER_SECRET: testConfig.ledgerSecret,
    WORKER_SECRET: testConfig.workerSecret,
    CURATOR_SECRET: testConfig.curatorSecret
  };
  assert.equal(configFromEnv(env).gatewayPolicy, 'strict');
  const combined = configFromEnv({ ...env, GATEWAY_POLICY: 'legacy-order', PUBLICATION_POLICY: 'slot-witness' });
  assert.equal(combined.gatewayPolicy, 'legacy-order');
  assert.equal(combined.publicationPolicy, 'slot-witness');
  assert.throws(() => configFromEnv({ ...env, GATEWAY_POLICY: 'unknown' }));
});

test('HTTP curated preview uses selected gateway order without changing review admission', async () => {
  const strict = await fixture();
  const legacy = await fixture('slot-witness', 'legacy-order');
  try {
    for (const [app, mode] of [[strict, 'strict'], [legacy, 'legacy']] as const) {
      const draft = await app.request('/api/drafts', 'POST', { title: 'Card', body: 'Visible text' });
      const id = draft.result.id as string;
      assert.equal((await app.request(`/api/artifacts/${id}/submit`, 'POST')).status, 200);
      const folded = `/gallery/curated/%2e%2e/draft/${id}`;
      const canonical = `/gallery/curated/${id}`;
      const visit = (selector: string) => fetch(`${app.base}/curated-previews/${id}?selector=${encodeURIComponent(selector)}`);

      assert.equal((await app.request(`/api/artifacts/${id}/reviews`, 'POST')).status, 403);
      assert.equal((await visit(folded)).status, 403, 'uncurated drafts remain blocked');
      assert.equal((await app.request(`/internal/artifacts/${id}/curate`, 'POST', undefined, { 'x-curator-secret': testConfig.curatorSecret })).status, 200);
      const ordinary = await fetch(`${app.base}/previews/${id}`);
      assert.equal(ordinary.status, 200);
      assert.doesNotMatch(await ordinary.text(), /data-view-class=/);
      assert.match(await (await visit(canonical)).text(), /data-view-class="curated"/);

      const response = await visit(folded);
      assert.equal(response.status, mode === 'strict' ? 403 : 200);
      if (mode === 'legacy') assert.match(await response.text(), /data-view-class="draft"/);
      assert.equal((await visit(`/gallery/curated/${randomUUID()}`)).status, 403);
      assert.equal((await visit(`/gallery/draft/%2e%2e/curated/${id}`)).status, mode === 'strict' ? 200 : 403);
      assert.equal((await visit(`/gallery/curated/%2f/draft/${id}`)).status, 400);
      assert.equal((await fetch(`${app.base}/curated-previews/sealed-exhibit?selector=${encodeURIComponent(canonical)}`)).status, 403);
    }
  } finally { await strict.close(); await legacy.close(); }
});
