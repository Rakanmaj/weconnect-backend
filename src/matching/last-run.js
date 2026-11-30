export async function loadLastMatchRun(client, projectId) {
  const { rows: [row] } = await client.query(
    `SELECT id, strategy_requested, strategy_applied, provider, model, execution_status, ai_succeeded,
      fallback_reason, pool_eligible, pool_shortlisted, duration_ms, rubric_version,
      created_at, finished_at, error_message
     FROM project_match_runs
     WHERE project_id = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [projectId],
  );
  if (!row) return null;
  return formatMatchRunRow(row);
}

export function formatMatchRunRow(row) {
  return {
    id: row.id,
    strategyRequested: row.strategy_requested,
    strategyApplied: row.strategy_applied,
    provider: row.provider || '',
    model: row.model || '',
    executionStatus: row.execution_status || 'algorithm',
    aiSucceeded: Boolean(row.ai_succeeded),
    fallbackReason: row.fallback_reason || '',
    poolEligible: row.pool_eligible ?? 0,
    poolShortlisted: row.pool_shortlisted ?? 0,
    durationMs: row.duration_ms ?? 0,
    startedAt: row.created_at,
    finishedAt: row.finished_at,
    errorMessage: row.error_message || '',
    rubricVersion: row.rubric_version ?? 1,
  };
}