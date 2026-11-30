/**
 * Company-safe candidate_evidence shape for Matches UI (no raw CV text).
 */
export function buildMatchEvidencePayload({
  row,
  rubric,
  validated,
  shortlistBreakdown,
  run,
}) {
  const legacy = {
    weeklyHours: row.weekly_hours == null ? null : Number(row.weekly_hours),
    placementScore: row.placement_score == null ? null : Number(row.placement_score),
    completions: row.completions == null ? null : Number(row.completions),
    reviewedProjects: row.reviewed_projects == null ? null : Number(row.reviewed_projects),
    practiceSkills: row.practice_skills || [],
  };

  const matching = {
    strategyRequested: run.strategyRequested,
    strategyApplied: run.strategyApplied,
    provider: run.provider || '',
    model: run.model || '',
    fallbackReason: run.fallbackReason || '',
    rubricVersion: rubric?.rubricVersion ?? 1,
    dimensions: validated?.dimensions ?? rubric?.dimensions ?? {},
    rubricDimensions: rubric?.dimensions ?? {},
    dimensionEvidence: rubric?.evidenceByDimension ?? {},
    unknowns: rubric?.unknowns ?? [],
    strengths: validated?.strengths ?? [],
    gaps: validated?.gaps ?? [],
    risks: validated?.risks ?? [],
    explanations: validated?.explanations ?? [],
    shortlistBreakdown: shortlistBreakdown ?? {},
    poolEligible: run.poolEligible ?? 0,
    poolShortlisted: run.poolShortlisted ?? 0,
    executionStatus: run.executionStatus || 'algorithm',
    aiSucceeded: Boolean(run.aiSucceeded),
  };

  return { ...legacy, matching };
}