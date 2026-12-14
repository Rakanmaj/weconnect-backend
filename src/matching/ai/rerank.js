import { matchingConfig } from '../config.js';
import { rankDevelopers } from '../../marketplace.js';
import { allowedEvidenceKeys, computeRubric } from '../rubric.js';
import { validateAiRanking } from './validate.js';
import { buildMatchEvidencePayload } from './evidence-payload.js';
import { resolveMatchingProvider } from './resolve-provider.js';

function algorithmFallbackTop(brief, rows, limit) {
  return rankDevelopers(brief, rows, limit);
}

/**
 * AI/hybrid rerank of shortlist candidates. Does not persist matches (B4).
 * Returns UI-ready rows with candidate_evidence.matching metadata.
 */
export async function rerankShortlist({
  brief,
  shortlistEntries,
  dossiersById,
  strategy: strategyOverride,
  provider: providerOverride,
  poolEligible,
}) {
  const cfg = matchingConfig();
  const strategyRequested = strategyOverride || cfg.strategy;
  const rows = shortlistEntries.map(entry => entry.row);
  const rubricById = new Map();
  for (const entry of shortlistEntries) {
    const packet = dossiersById.get(entry.row.id)?.packet;
    rubricById.set(entry.row.id, computeRubric(brief, packet));
  }

  const run = {
    strategyRequested,
    strategyApplied: strategyRequested,
    provider: '',
    model: cfg.aiModel,
    fallbackReason: '',
    poolEligible: poolEligible ?? rows.length,
    poolShortlisted: shortlistEntries.length,
    rubricVersion: cfg.rubricVersion,
    executionStatus: 'algorithm',
    aiSucceeded: false,
  };

  if (!['hybrid', 'ai'].includes(strategyRequested)) {
    run.strategyApplied = 'algorithm';
    run.executionStatus = 'algorithm';
    return buildAlgorithmResult(brief, rows, rubricById, shortlistEntries, run);
  }

  const provider = providerOverride || resolveMatchingProvider();
  const items = shortlistEntries.map(entry => {
    const dossier = dossiersById.get(entry.row.id);
    return {
      developerId: entry.row.id,
      packet: dossier?.packet,
      rubric: rubricById.get(entry.row.id),
      allowedEvidenceKeys: allowedEvidenceKeys(dossier?.packet || {}),
      shortlist: entry.shortlist,
    };
  });

  try {
    const raw = await provider.rank({ brief, items, model: cfg.aiModel, timeoutMs: cfg.aiTimeoutMs });
    run.provider = provider.name;
    const validated = validateAiRanking(raw, dossiersById, rubricById);
    const expected = Math.min(cfg.matchTopN, rows.length);
    if (validated.length < expected) throw new Error('Model returned too few distinct candidates.');

    if (provider.name === 'groq') {
      run.strategyApplied = strategyRequested;
      run.executionStatus = 'live_ai';
      run.aiSucceeded = true;
    } else {
      run.strategyApplied = 'algorithm';
      run.executionStatus = 'mock';
      run.aiSucceeded = false;
      run.fallbackReason = run.fallbackReason || 'Live AI was not invoked (mock matching provider).';
    }

    const ranked = [...validated].sort((a, b) => b.totalScore - a.totalScore || String(a.developerId).localeCompare(String(b.developerId)));
    const top = ranked.slice(0, cfg.matchTopN);

    return {
      run,
      matches: top.map((row, index) => toMatchRow({
        brief,
        row: rows.find(r => r.id === row.developerId),
        rank: index + 1,
        rubric: rubricById.get(row.developerId),
        validated: row,
        shortlistBreakdown: shortlistEntries.find(e => e.row.id === row.developerId)?.shortlist?.breakdown,
        run,
      })),
    };
  } catch (error) {
    run.strategyApplied = 'algorithm';
    run.executionStatus = 'fallback';
    run.aiSucceeded = false;
    run.fallbackReason = String(error.message || 'AI rerank failed').slice(0, 2000);
    run.provider = provider.name || 'unknown';
    const fallback = buildAlgorithmResult(brief, rows, rubricById, shortlistEntries, run);
    return fallback;
  }
}

function buildAlgorithmResult(brief, rows, rubricById, shortlistEntries, run) {
  if (run.executionStatus !== 'fallback') run.executionStatus = 'algorithm';
  run.aiSucceeded = false;
  if (run.executionStatus !== 'fallback') run.strategyApplied = 'algorithm';
  const topN = matchingConfig().matchTopN;
  const top = algorithmFallbackTop(brief, rows, Math.min(topN, rows.length));
  const breakdownById = new Map(shortlistEntries.map(e => [e.row.id, e.shortlist?.breakdown]));
  return {
    run,
    matches: top.map((row, index) => {
      const rubric = rubricById.get(row.id) || computeRubric(brief, {});
      return toMatchRow({
        brief,
        row,
        rank: index + 1,
        rubric,
        validated: {
          developerId: row.id,
          dimensions: rubric.dimensions,
          totalScore: rubric.totalScore,
          strengths: [],
          gaps: rubric.unknowns.map(u => ({ text: u.reason, evidenceKeys: [u.key], unknown: true })),
          risks: [],
          explanations: row.reasons?.map(text => ({
            text,
            evidenceKeys: rubric.evidenceByDimension.requirementsFit?.length
              ? rubric.evidenceByDimension.requirementsFit.slice(0, 1)
              : [`unknown:${rubric.unknowns[0]?.field || 'cv'}`],
          })) || [],
        },
        shortlistBreakdown: breakdownById.get(row.id),
        run,
      });
    }),
  };
}

function toMatchRow({ brief, row, rank, rubric, validated, shortlistBreakdown, run }) {
  const total = validated?.totalScore ?? rubric.totalScore ?? row.total ?? 0;
  const reasons = (validated.explanations || []).map(item => item.text);
  if (!reasons.length) {
    reasons.push(...(row.reasons?.length ? row.reasons : rankDevelopers(brief, [row], 1)[0].reasons));
  }

  return {
    developerId: row.id,
    rank,
    totalScore: total,
    breakdown: validated.dimensions || rubric.dimensions,
    reasons,
    candidateEvidence: buildMatchEvidencePayload({
      row,
      rubric,
      validated,
      shortlistBreakdown,
      run,
    }),
  };
}
