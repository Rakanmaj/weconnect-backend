/** Load raw developer rows for dossier assembly — no mock fields. */

export async function loadDeveloperCore(client, developerId) {
  const { rows: [row] } = await client.query(`
    SELECT u.id, u.first_name, u.last_name, u.email, u.account_status,
      d.career_path, d.skills, d.bio, d.education, d.years_experience, d.career_goals,
      d.github_url, d.linkedin_url, d.portfolio_url, d.weekly_hours, d.available_from::text AS available_from,
      d.preferred_position, v.status AS verification_status
    FROM users u
    JOIN developer_profiles d ON d.user_id = u.id
    LEFT JOIN account_verifications v ON v.user_id = u.id
    WHERE u.id = $1 AND u.role = 'developer'`, [developerId]);
  return row || null;
}

export async function loadDemonstratedGrowth(client, developerId) {
  const { rows: completions } = await client.query(`
    SELECT a.kind, v.title, s.name AS skill_name, c.completed_at, t.score
    FROM growth_completions c
    JOIN growth_activities a ON a.id = c.activity_id
    JOIN growth_attempts t ON t.id = c.attempt_id
    JOIN growth_activity_versions v ON v.activity_id = t.activity_id AND v.version = t.version
    LEFT JOIN growth_skills s ON s.id = a.skill_id
    WHERE c.user_id = $1
    ORDER BY c.completed_at DESC
    LIMIT 40`, [developerId]);

  const { rows: placementRows } = await client.query(`
    SELECT av.title, max(a.score)::int AS best_score, av.career_paths
    FROM growth_attempts a
    JOIN growth_activities g ON g.id = a.activity_id
    JOIN growth_activity_versions av ON av.activity_id = a.activity_id AND av.version = a.version
    WHERE a.user_id = $1 AND g.kind = 'assessment' AND a.status = 'passed'
    GROUP BY av.title, av.career_paths
    ORDER BY best_score DESC
    LIMIT 10`, [developerId]);

  const { rows: [practice] } = await client.query(`
    SELECT count(*)::int AS completions,
      coalesce(array_agg(DISTINCT s.name::text) FILTER (WHERE s.id IS NOT NULL AND a.kind='challenge'), ARRAY[]::text[]) AS practice_skills
    FROM growth_completions c
    JOIN growth_activities a ON a.id = c.activity_id
    LEFT JOIN growth_skills s ON s.id = a.skill_id
    WHERE c.user_id = $1`, [developerId]);

  return { completions, placementRows, practiceSkills: practice?.practice_skills || [], completionCount: practice?.completions || 0 };
}

export async function loadCompanyDeliveryHistory(client, developerId) {
  const { rows: evaluations } = await client.query(`
    SELECT p.title AS project_title, e.score, e.outcome, e.on_time, e.requirements_accuracy, e.published_at
    FROM project_evaluations e
    JOIN project_matches m ON m.id = e.match_id
    JOIN company_projects p ON p.id = m.project_id
    WHERE m.developer_id = $1
    ORDER BY e.published_at DESC NULLS LAST
    LIMIT 15`, [developerId]);

  const { rows: [milestoneStats] } = await client.query(`
    SELECT count(*) FILTER (WHERE s.status = 'accepted')::int AS milestones_accepted,
      count(*) FILTER (WHERE s.status IN ('submitted','accepted'))::int AS milestones_submitted
    FROM phase_submissions s
    JOIN project_matches m ON m.id = s.match_id
    WHERE m.developer_id = $1 AND m.status IN ('accepted','selected','hired')`, [developerId]);

  return { evaluations, milestoneStats: milestoneStats || { milestones_accepted: 0, milestones_submitted: 0 } };
}

export async function loadCvExcerpt(client, developerId) {
  const { rows: [cvFile] } = await client.query(`
    SELECT f.id, f.byte_size, t.extracted_text, t.extraction_status, t.content_sha256
    FROM profile_files f
    LEFT JOIN profile_cv_text t ON t.file_id = f.id
    WHERE f.user_id = $1 AND f.kind = 'cv'
    ORDER BY f.created_at DESC
    LIMIT 1`, [developerId]);
  if (!cvFile) {
    return { present: false, extractionStatus: 'none', textForModel: '', sourceKey: null };
  }
  const status = cvFile.extraction_status || 'empty';
  const text = status === 'ok' ? String(cvFile.extracted_text || '').trim() : '';
  const blocked = new Set(['failed', 'unsupported', 'empty', 'ocr_required']);
  const capped = blocked.has(status) ? '' : text.slice(0, 12000);
  return {
    present: true,
    extractionStatus: status,
    sourceKey: `cv:${cvFile.id}`,
    textForModel: capped,
    charCount: capped.length,
  };
}
