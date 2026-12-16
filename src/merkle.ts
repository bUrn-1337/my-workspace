import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const sha256 = (data: Buffer): Buffer => createHash('sha256').update(data).digest();
const fromHex = (hex: string): Buffer => Buffer.from(hex, 'hex');

export function leafHash(payload: string): string {
  return sha256(Buffer.concat([Buffer.from([0]), Buffer.from(payload)])).toString('hex');
}

function nodeHash(left: string, right: string): string {
  return sha256(Buffer.concat([Buffer.from([1]), fromHex(left), fromHex(right)])).toString('hex');
}

function splitPoint(size: number): number {
  let value = 1;
  while (value * 2 < size) value *= 2;
  return value;
}

export function merkleRoot(leaves: string[]): string {
  if (leaves.length === 0) return sha256(Buffer.alloc(0)).toString('hex');
  if (leaves.length === 1) return leafHash(leaves[0]!);
  const split = splitPoint(leaves.length);
  return nodeHash(merkleRoot(leaves.slice(0, split)), merkleRoot(leaves.slice(split)));
}

export function inclusionPath(leaves: string[], index: number): string[] {
  if (!Number.isInteger(index) || index < 0 || index >= leaves.length) throw new Error('invalid leaf index');
  if (leaves.length === 1) return [];
  const split = splitPoint(leaves.length);
  if (index < split) return [...inclusionPath(leaves.slice(0, split), index), merkleRoot(leaves.slice(split))];
  return [...inclusionPath(leaves.slice(split), index - split), merkleRoot(leaves.slice(0, split))];
}

export function verifyInclusion(payload: string, index: number, size: number, path: string[], expectedRoot: string): boolean {
  if (!Number.isInteger(size) || size < 1 || !Number.isInteger(index) || index < 0 || index >= size) return false;
  if (!/^[a-f0-9]{64}$/.test(expectedRoot) || path.some((hash) => !/^[a-f0-9]{64}$/.test(hash))) return false;
  let position = 0;
  function rebuild(start: number, count: number): string {
    if (count === 1) return leafHash(payload);
    const split = splitPoint(count);
    let result: string;
    if (index < start + split) {
      result = rebuild(start, split);
      const sibling = path[position++];
      if (!sibling) throw new Error('short proof');
      return nodeHash(result, sibling);
    }
    result = rebuild(start + split, count - split);
    const sibling = path[position++];
    if (!sibling) throw new Error('short proof');
    return nodeHash(sibling, result);
  }
  try {
    return rebuild(0, size) === expectedRoot && position === path.length;
  } catch {
    return false;
  }
}

export function signCheckpoint(size: number, root: string, secret: string): string {
  return createHmac('sha256', secret).update(`${size}:${root}`).digest('hex');
}

export function verifyCheckpoint(size: number, root: string, signature: string, secret: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(signature)) return false;
  const actual = Buffer.from(signature, 'hex');
  const expected = Buffer.from(signCheckpoint(size, root, secret), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
