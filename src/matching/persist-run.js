export async function insertProjectMatchRun(clientOrPool, projectId, run, { durationMs, startedAt, finishedAt, errorMessage = '' }) {
  const query = (sql, values) => clientOrPool.query(sql, values);
  const { rows: [row] } = await query(
    `INSERT INTO project_match_runs(
      project_id, strategy_requested, strategy_applied, provider, model,
      pool_eligible, pool_shortlisted, fallback_reason, rubric_version,
      execution_status, ai_succeeded, duration_ms, created_at, finished_at, error_message
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
    RETURNING *`,
    [
      projectId,
      run.strategyRequested,
      run.strategyApplied,
      run.provider || '',
      run.model || '',
      run.poolEligible ?? 0,
      run.poolShortlisted ?? 0,
      run.fallbackReason || '',
      run.rubricVersion ?? 1,
      run.executionStatus || 'algorithm',
      Boolean(run.aiSucceeded),
      Math.max(0, durationMs || 0),
      startedAt || new Date(),
      finishedAt || new Date(),
      String(errorMessage || '').slice(0, 2000),
    ],
  );
  return row;
}