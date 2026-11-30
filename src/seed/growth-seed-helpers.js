export async function resolveGrowthCatalog(pool) {
  const challenges = (await pool.query(
    `SELECT a.id, a.slug, s.slug AS skill_slug
     FROM growth_activities a
     LEFT JOIN growth_skills s ON s.id = a.skill_id
     WHERE a.kind = 'challenge' AND a.published_version IS NOT NULL
     ORDER BY a.position NULLS LAST, a.slug`,
  )).rows;
  const bySkill = {};
  for (const row of challenges) {
    if (row.skill_slug && !bySkill[row.skill_slug]) bySkill[row.skill_slug] = row.id;
  }
  const assessments = Object.fromEntries(
    (await pool.query(
      `SELECT id, slug FROM growth_activities WHERE kind = 'assessment' AND published_version IS NOT NULL`,
    )).rows.map(r => [r.slug, r.id]),
  );
  return { bySkill, assessments, defaultChallenge: challenges[0]?.id };
}

async function addCompletion(client, userId, activityId, score = 88) {
  const { rows: verRows } = await client.query(
    "SELECT published_version AS version FROM growth_activities WHERE id = $1",
    [activityId],
  );
  if (!verRows[0]?.version) return;
  const version = verRows[0].version;
  const { rows: attemptRows } = await client.query(
    `INSERT INTO growth_attempts(user_id,activity_id,version,status,score,submitted_at)
     VALUES($1,$2,$3,'passed',$4,NOW()) RETURNING id`,
    [userId, activityId, version, score],
  );
  await client.query(
    `INSERT INTO growth_completions(user_id,activity_id,attempt_id,completed_at)
     VALUES($1,$2,$3,NOW()) ON CONFLICT DO NOTHING`,
    [userId, activityId, attemptRows[0].id],
  );
}

async function addAssessment(client, userId, activityId, score) {
  const { rows: verRows } = await client.query(
    "SELECT published_version AS version FROM growth_activities WHERE id = $1",
    [activityId],
  );
  if (!verRows[0]?.version) return;
  const { rows: prior } = await client.query(
    `SELECT 1 FROM growth_attempts WHERE user_id = $1 AND activity_id = $2 AND status = 'passed' LIMIT 1`,
    [userId, activityId],
  );
  if (prior[0]) return;
  await client.query(
    `INSERT INTO growth_attempts(user_id,activity_id,version,status,score,submitted_at)
     VALUES($1,$2,$3,'passed',$4,NOW())`,
    [userId, activityId, verRows[0].version, score],
  );
}

export async function applyDeveloperGrowth(client, userId, growth, catalog) {
  if (!growth) return;
  for (let i = 0; i < (growth.challengeSkills?.length || 0); i++) {
    const skill = growth.challengeSkills[i];
    const rounds = growth.challengeRounds?.[i] ?? 2;
    const activityId = catalog.bySkill[skill] || catalog.defaultChallenge;
    if (!activityId) continue;
    for (let r = 0; r < rounds; r++) {
      await addCompletion(client, userId, activityId, 78 + r + i);
    }
  }
  if (growth.assessmentSlug && growth.assessmentScore != null) {
    const assessmentId = catalog.assessments[growth.assessmentSlug];
    if (assessmentId) await addAssessment(client, userId, assessmentId, growth.assessmentScore);
  }
}