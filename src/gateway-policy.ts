export type GatewayPolicy = 'strict' | 'legacy-order';
export type PreviewView = 'draft' | 'curated';

export interface PreviewTarget {
  view: PreviewView;
  artifactId: string;
}

export interface PreviewResolution {
  validated: PreviewTarget;
  rendered: PreviewTarget;
}

const ARTIFACT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function target(segments: string[]): PreviewTarget | null {
  if (segments.length < 3 || segments[0] !== 'gallery') return null;
  const view = segments[1];
  const artifactId = segments.at(-1);
  if ((view !== 'draft' && view !== 'curated') || !artifactId || !ARTIFACT_ID.test(artifactId)) return null;
  return { view, artifactId };
}

function decodedSegments(raw: string[]): string[] | null {
  const normalized: string[] = [];
  try {
    for (const segment of raw) {
      const decoded = decodeURIComponent(segment);
      if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) return null;
      if (decoded === '.') continue;
      if (decoded === '..') {
        if (normalized.length <= 1) return null;
        normalized.pop();
      } else {
        normalized.push(decoded);
      }
    }
  } catch {
    return null;
  }
  return normalized;
}

/** Resolves a challenge-local virtual selector, not an HTTP request target. */
export function resolvePreviewPath(path: string, policy: GatewayPolicy): PreviewResolution | null {
  if (path.length > 512 || !path.startsWith('/') || path.includes('?') || path.includes('#')) return null;
  const raw = path.slice(1).split('/');
  if (raw.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  const rawValidation = policy === 'legacy-order' ? target(raw) : null;
  if (policy === 'legacy-order' && !rawValidation) return null;
  const decoded = decodedSegments(raw);
  if (!decoded) return null;
  const rendered = target(decoded);
  const validated = policy === 'strict' ? rendered : rawValidation;
  return validated && rendered ? { validated, rendered } : null;
}
