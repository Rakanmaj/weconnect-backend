import { matchingConfig } from '../config.js';
import { allowedEvidenceKeys, computeRubric } from '../rubric.js';
import { recentRecommendations } from '../shortlist.js';
import { validateAiRanking } from './validate.js';
import { buildMatchEvidencePayload } from './evidence-payload.js';
import { resolveMatchingProvider } from './resolve-provider.js';

const MAX_ROTATION_SCORE_GAP = 4;
const MAX_ROTATION_REQUIREMENTS_GAP = 5;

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
    return { run, matches: selectMatches(brief, shortlistEntries, rubricById, [], run, cfg.matchTopN) };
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

    return {
      run,
      matches: selectMatches(brief, shortlistEntries, rubricById, validated, run, cfg.matchTopN),
    };
  } catch (error) {
    run.strategyApplied = 'algorithm';
    run.executionStatus = 'fallback';
    run.aiSucceeded = false;
    run.fallbackReason = String(error.message || 'AI rerank failed').slice(0, 2000);
    run.provider = provider.name || 'unknown';
    return { run, matches: selectMatches(brief, shortlistEntries, rubricById, [], run, cfg.matchTopN) };
  }
}

function selectMatches(brief, entries, rubricById, validated, run, limit) {
  const aiById = new Map(validated.map(candidate => [candidate.developerId, candidate]));
  // Candidates skipped by the model stay eligible with their independently computed rubric.
  const ranked = entries.map(({ row, shortlist }) => {
    const rubric = rubricById.get(row.id);
    const evaluated = aiById.get(row.id) ?? {
      dimensions: rubric.dimensions,
      totalScore: rubric.totalScore,
      explanations: [],
      gaps: rubric.unknowns.map(item => ({ text: item.reason, evidenceKeys: [item.key], unknown: true })),
    };
    return { row, rubric, evaluated, shortlist };
  }).sort((a, b) => b.evaluated.totalScore - a.evaluated.totalScore ||
    recentRecommendations(a.row) - recentRecommendations(b.row) || String(a.row.id).localeCompare(String(b.row.id)));

  const selected = ranked.slice(0, limit);
  const cutoff = selected.at(-1);
  let rotated;
  if (cutoff && limit > 1) {
    const closeFits = ranked.slice(limit).filter(candidate =>
      cutoff.evaluated.totalScore - candidate.evaluated.totalScore <= MAX_ROTATION_SCORE_GAP &&
      cutoff.rubric.totalScore - candidate.rubric.totalScore <= MAX_ROTATION_SCORE_GAP &&
      candidate.rubric.dimensions.technical >= cutoff.rubric.dimensions.technical &&
      cutoff.rubric.dimensions.requirementsFit - candidate.rubric.dimensions.requirementsFit <= MAX_ROTATION_REQUIREMENTS_GAP &&
      recentRecommendations(candidate.row) < recentRecommendations(cutoff.row));
    rotated = closeFits.sort((a, b) => recentRecommendations(a.row) - recentRecommendations(b.row) ||
      b.evaluated.totalScore - a.evaluated.totalScore)[0];
    if (rotated) selected[selected.length - 1] = rotated;
  }

  return selected.map(({ row, rubric, evaluated, shortlist }, index) => toMatchRow({
    brief, row, rank: index + 1, rubric, validated: evaluated,
    shortlistBreakdown: shortlist?.breakdown, run, rotated: rotated?.row.id === row.id,
  }));
}

function toMatchRow({ brief, row, rank, rubric, validated, shortlistBreakdown, run, rotated }) {
  const total = validated?.totalScore ?? rubric.totalScore ?? row.total ?? 0;
  const reasons = (validated.explanations || []).map(item => item.text);
  if (!reasons.length) {
    if (row.career_path && row.career_path === brief.career_path) reasons.push(`Career path matches ${brief.career_path}.`);
    const { demonstrated, claimed } = rubric.skillCoverage;
    if (demonstrated) reasons.push(`${demonstrated} requested skill(s) demonstrated on the platform.`);
    if (claimed) reasons.push(`${claimed} requested skill(s) listed on the profile without platform evidence.`);
    if (rubric.dimensions.assessments != null) reasons.push(`Relevant assessment: ${rubric.dimensions.assessments}%.`);
    if (rubric.dimensions.deliveryHistory != null) reasons.push('Prior project delivery evaluations contribute to the score.');
    if (!reasons.length) reasons.push('Verified profile meets the project eligibility checks.');
  }
  if (rotated) reasons.push('Comparable project fit with fewer recent recommendations.');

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
