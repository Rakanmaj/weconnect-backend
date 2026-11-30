import { matchingConfig } from './config.js';
import { ensureDeveloperDossier } from './dossier/store.js';
import { loadEligibleDevelopers } from './eligible.js';
import { shortlistCandidates } from './shortlist.js';
import { rerankShortlist } from './ai/rerank.js';
import { resolveMatchingProvider } from './ai/resolve-provider.js';
import { persistBriefEmbedding, persistDeveloperEmbedding } from './embeddings/store.js';
import { semanticMatchScores } from './embeddings/semantic.js';

function projectPoolSize(project) {
  const configured = Number(project.matching_pool_size);
  const fallback = matchingConfig().shortlistSize;
  const size = Number.isFinite(configured) ? configured : fallback;
  return Math.min(50, Math.max(5, size));
}

/**
 * Compute matches outside the project update transaction. Dossier and embedding caches may be written.
 */
export async function computeProjectMatches(pool, { project, brief, provider, strategy } = {}) {
  const startedAt = new Date();
  const t0 = Date.now();
  const client = await pool.connect();
  let eligible;
  try {
    eligible = await loadEligibleDevelopers(client, project);
  } finally {
    client.release();
  }

  const cfg = matchingConfig();
  const strategyRequested = strategy || cfg.strategy;
  const runMeta = {
    strategyRequested,
    strategyApplied: strategyRequested,
    provider: '',
    model: cfg.aiModel,
    fallbackReason: '',
    rubricVersion: cfg.rubricVersion,
    poolEligible: eligible.length,
    poolShortlisted: 0,
    executionStatus: 'algorithm',
    aiSucceeded: false,
  };

  if (!eligible.length) {
    return {
      ok: false,
      code: 'NO_ELIGIBLE',
      message: 'No verified developers are available to match yet.',
      run: runMeta,
      matches: [],
      durationMs: Date.now() - t0,
      startedAt,
      finishedAt: new Date(),
    };
  }

  const dossiersById = new Map();
  const dossierClient = await pool.connect();
  try {
    for (const row of eligible) {
      const dossier = await ensureDeveloperDossier(dossierClient, row.id);
      if (!dossier?.packet) continue;
      dossiersById.set(row.id, { packet: dossier.packet });
    }
  } finally {
    dossierClient.release();
  }

  try {
    const embClient = await pool.connect();
    try {
      await persistBriefEmbedding(embClient, project.id, brief);
      for (const row of eligible) {
        const dossier = dossiersById.get(row.id);
        if (dossier?.packet) await persistDeveloperEmbedding(embClient, row.id, dossier.packet);
      }
    } finally {
      embClient.release();
    }
  } catch {
    /* embedding persistence is best-effort */
  }

  const candidates = eligible.filter(row => dossiersById.has(row.id));
  const poolForSemantic = shortlistCandidates(brief, candidates, dossiersById, 50).candidates;
  const semanticScores = await semanticMatchScores(brief, poolForSemantic, dossiersById);
  const shortlist = shortlistCandidates(
    brief,
    poolForSemantic.map(({ row }) => row),
    dossiersById,
    projectPoolSize(project),
    semanticScores,
  );
  runMeta.poolShortlisted = shortlist.candidates.length;

  const resolvedProvider = provider || resolveMatchingProvider();
  const reranked = await rerankShortlist({
    brief,
    shortlistEntries: shortlist.candidates,
    dossiersById,
    strategy: strategyRequested,
    provider: resolvedProvider,
    poolEligible: eligible.length,
  });

  Object.assign(runMeta, reranked.run);
  const finishedAt = new Date();

  return {
    ok: true,
    run: runMeta,
    matches: reranked.matches,
    durationMs: Date.now() - t0,
    startedAt,
    finishedAt,
    eligibleCount: eligible.length,
    shortlistCount: shortlist.candidates.length,
  };
}
