export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

export function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export function previewHtml(title: string, body: string, view?: 'draft' | 'curated'): string {
  const marker = view ? ` data-view-class="${view}"` : '';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Preview: ${escapeHtml(title)}</title><main${marker}><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p><small>Ordinary preview; no review authority.</small></main></html>`;
}

export function reviewHtml(artifactId: string, reviewId: string, documentId: string, ticket: string, nonce: string): string {
  const expected = safeJson({ artifactId, reviewId, documentId });
  const viewer = `/viewers/${encodeURIComponent(reviewId)}?ticket=${encodeURIComponent(ticket)}`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Curator Review</title><h1>Curator Review</h1><iframe id="viewer" title="Exhibit viewer" src="${escapeHtml(viewer)}"></iframe><p id="status">Waiting for display completion</p><script nonce="${nonce}">
  const expected = ${expected};
  const frame = document.getElementById('viewer');
  addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    const value = event.data;
    if (!value || value.type !== 'display-complete' || value.artifactId !== expected.artifactId || value.reviewId !== expected.reviewId || value.documentId !== expected.documentId) return;
    if (new URL(frame.contentWindow.location.href).pathname !== '/viewers/' + encodeURIComponent(expected.reviewId)) return;
    document.documentElement.dataset.reviewReady = 'true';
    document.getElementById('status').textContent = 'Displayed document completed';
  });
  </script></html>`;
}

export function viewerHtml(title: string, body: string, artifactId: string, reviewId: string, documentId: string, nonce: string): string {
  const message = safeJson({ type: 'display-complete', artifactId, reviewId, documentId });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escapeHtml(title)}</title><h2>${escapeHtml(title)}</h2><p>${escapeHtml(body)}</p><button id="complete" type="button">Complete display</button><script nonce="${nonce}">
  document.getElementById('complete').addEventListener('click', () => parent.postMessage(${message}, location.origin));
  </script></html>`;
}
