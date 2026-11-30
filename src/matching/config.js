const DEFAULT_POOL = 20;

export function matchingConfig() {
  const strategy = (process.env.MATCHING_STRATEGY || 'algorithm').toLowerCase();
  const pool = Number(process.env.MATCHING_SHORTLIST_SIZE || DEFAULT_POOL);
  return {
    strategy: ['algorithm', 'hybrid', 'ai'].includes(strategy) ? strategy : 'algorithm',
    shortlistSize: Number.isFinite(pool) ? Math.min(50, Math.max(5, pool)) : DEFAULT_POOL,
    aiModel: process.env.MATCHING_MODEL || process.env.GROQ_EXAM_MODEL || 'openai/gpt-oss-120b',
    aiTimeoutMs: Number(process.env.MATCHING_TIMEOUT_MS || 25000),
    dossierPacketVersion: 1,
    rubricVersion: 1,
  };
}