/** SQL eligibility — broad pool; no career-path or skill-tag exclusion. */

export async function loadEligibleDevelopers(client, project) {
  const params = [project.weekly_hours, project.matching_experience_max ?? null, project.id ?? null];
  const { rows } = await client.query(`
    WITH recent_recommendations AS (
      SELECT developer_id,count(*)::int AS total FROM project_matches
      WHERE created_at>=NOW()-INTERVAL '30 days' AND project_id IS DISTINCT FROM $3::uuid
      GROUP BY developer_id
    )
    SELECT u.id, u.first_name, u.last_name, d.career_path, d.skills, d.weekly_hours, d.years_experience,
      coalesce(recent_recommendations.total,0) AS recent_recommendation_count,
      practice.completions, practice.reviewed_projects, practice.practice_skills,
      (SELECT max(a.score) FROM growth_attempts a JOIN growth_activities g ON g.id=a.activity_id
        JOIN growth_activity_versions av ON av.activity_id=a.activity_id AND av.version=a.version
        WHERE a.user_id=u.id AND g.kind='assessment' AND a.status='passed') AS placement_score
    FROM users u
    JOIN developer_profiles d ON d.user_id=u.id
    JOIN account_verifications v ON v.user_id=u.id AND v.status='verified'
    LEFT JOIN recent_recommendations ON recent_recommendations.developer_id=u.id
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS completions,
        count(*) FILTER (WHERE a.kind='project')::int AS reviewed_projects,
        coalesce(array_agg(DISTINCT s.name::text) FILTER (WHERE s.id IS NOT NULL), ARRAY[]::text[]) AS practice_skills
      FROM growth_completions c
      JOIN growth_activities a ON a.id=c.activity_id
      LEFT JOIN growth_skills s ON s.id=a.skill_id
      WHERE c.user_id=u.id
    ) practice
    WHERE u.role='developer' AND u.account_status='active'
      AND ($1::smallint IS NULL OR d.weekly_hours >= $1)
      AND ($2::smallint IS NULL OR d.years_experience <= $2)
      AND ($3::uuid IS NULL OR NOT EXISTS (
        SELECT 1 FROM project_matches pm
        WHERE pm.project_id = $3 AND pm.developer_id = u.id
          AND pm.status <> 'proposed'
      ))
  `, params);
  return rows;
}
