/** Stable company API shape for match rows and candidate evidence (no CV text). */

const EMPTY_MATCHING = {
  strategyRequested: 'algorithm',
  strategyApplied: 'algorithm',
  provider: '',
  model: '',
  fallbackReason: '',
  rubricVersion: 1,
  dimensions: {},
  rubricDimensions: {},
  dimensionEvidence: {},
  unknowns: [],
  strengths: [],
  gaps: [],
  risks: [],
  explanations: [],
  shortlistBreakdown: {},
  poolEligible: 0,
  poolShortlisted: 0,
  executionStatus: 'legacy',
  aiSucceeded: false,
};

export function normalizeCandidateEvidence(raw) {
  const evidence = raw && typeof raw === 'object' ? { ...raw } : {};
  const matching = { ...EMPTY_MATCHING, ...(evidence.matching || {}) };
  if (!evidence.matching) {
    matching.executionStatus = 'legacy';
    matching.aiSucceeded = false;
  }
  return {
    weeklyHours: evidence.weeklyHours ?? evidence.weekly_hours ?? null,
    placementScore: evidence.placementScore ?? evidence.placement_score ?? null,
    completions: evidence.completions ?? null,
    reviewedProjects: evidence.reviewedProjects ?? evidence.reviewed_projects ?? null,
    practiceSkills: evidence.practiceSkills || evidence.practice_skills || [],
    matching,
  };
}

export function normalizeProjectMatchRow(row) {
  const evidence = row.candidate_evidence;
  const parsed = typeof evidence === 'string'
    ? (() => { try { return JSON.parse(evidence); } catch { return {}; } })()
    : (evidence || {});
  return {
    ...row,
    candidate_evidence: normalizeCandidateEvidence(parsed),
  };
}