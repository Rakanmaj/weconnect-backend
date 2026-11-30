import { createHash } from 'node:crypto';

export function packetDigest(packet) {
  const canonical = JSON.stringify(packet);
  return createHash('sha256').update(canonical).digest('hex');
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}