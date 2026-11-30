import { buildDeveloperMatchPacket, formatPacketText } from './build-packet.js';

export async function getCachedDossier(client, developerId) {
  const { rows: [row] } = await client.query(
    'SELECT developer_id, revision, packet, packet_digest, built_at FROM developer_matching_dossiers WHERE developer_id=$1',
    [developerId],
  );
  return row || null;
}

export async function saveDossier(client, built) {
  const { rows: [row] } = await client.query(`
    INSERT INTO developer_matching_dossiers(developer_id, revision, packet, packet_digest, built_at)
    VALUES ($1, 1, $2::jsonb, $3, NOW())
    ON CONFLICT (developer_id) DO UPDATE SET
      revision = developer_matching_dossiers.revision + 1,
      packet = EXCLUDED.packet,
      packet_digest = EXCLUDED.packet_digest,
      built_at = NOW()
    RETURNING developer_id, revision, packet, packet_digest, built_at`,
  [built.developerId, JSON.stringify(built.packet), built.digest]);
  return row;
}

export async function ensureDeveloperDossier(client, developerId, { force = false } = {}) {
  if (!force) {
    const cached = await getCachedDossier(client, developerId);
    if (cached) {
      const packet = typeof cached.packet === 'string' ? JSON.parse(cached.packet) : cached.packet;
      return {
        ...cached,
        packet,
        packetText: formatPacketText(packet, ''),
        fromCache: true,
      };
    }
  }
  const built = await buildDeveloperMatchPacket(client, developerId);
  if (!built) return null;
  const saved = await saveDossier(client, built);
  return { ...saved, packet: built.packet, packetText: built.packetText, fromCache: false };
}

export async function invalidateDeveloperDossier(client, developerId) {
  await client.query('DELETE FROM developer_matching_dossiers WHERE developer_id=$1', [developerId]);
}