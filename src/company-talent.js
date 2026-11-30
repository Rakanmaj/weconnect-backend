import { Router } from 'express';
import { authenticationRequired, roleRequired } from './auth.js';
import { requireCompanyPermission } from './company-access.js';
import { fail, validId } from './errors.js';
import { overallLevel } from './growth-grading.js';
import { loadDemonstratedGrowth } from './matching/dossier/sources.js';

const FILE_SELECT = 'id, kind, original_name AS name, mime_type AS "mimeType", byte_size AS size, created_at AS "createdAt"';

async function assertCompanyTalentAccess(pool, companyId, developerId) {
  const { rows } = await pool.query(
    `SELECT 1
     FROM project_matches m
     JOIN company_projects p ON p.id = m.project_id
     WHERE m.developer_id = $1 AND p.company_user_id = $2
     LIMIT 1`,
    [developerId, companyId],
  );
  if (!rows[0]) fail(404, 'Developer not found in your talent pool.');
}

async function loadPlatformSkills(client, developerId, careerPath) {
  const { rows } = await client.query(
    `SELECT s.name,
      (SELECT count(*)::int FROM growth_completions c
        JOIN growth_activities a ON a.id = c.activity_id
        WHERE c.user_id = $1 AND a.skill_id = s.id AND a.kind = 'challenge') AS completed,
      s.level2_threshold, s.master_threshold
     FROM growth_skills s
     WHERE s.status = 'published'
       AND ($2 = '' OR $2 = ANY(s.career_paths))
       AND EXISTS (
         SELECT 1 FROM growth_completions c
         JOIN growth_activities a ON a.id = c.activity_id
         WHERE c.user_id = $1 AND a.skill_id = s.id
       )
     ORDER BY s.name`,
    [developerId, careerPath || ''],
  );
  return rows.map(row => {
    const completed = Number(row.completed) || 0;
    const level =
      completed >= Number(row.master_threshold)
        ? 'Master'
        : completed >= Number(row.level2_threshold)
          ? 'Level 2'
          : completed > 0
            ? 'Level 1'
            : 'Locked';
    return { name: row.name, level, verified: completed > 0 };
  });
}

export async function loadCompanyDeveloperProfile(pool, companyId, developerId) {
  await assertCompanyTalentAccess(pool, companyId, developerId);

  const client = await pool.connect();
  try {
    const { rows: [core] } = await client.query(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.email_verified_at IS NOT NULL AS email_verified,
        d.preferred_position, d.career_path, d.location, d.bio, d.phone, d.education, d.skills,
        d.years_experience, d.career_goals, d.github_url, d.linkedin_url, d.portfolio_url,
        d.weekly_hours, d.available_from::text AS available_from,
        v.status AS verification_status
       FROM users u
       JOIN developer_profiles d ON d.user_id = u.id
       LEFT JOIN account_verifications v ON v.user_id = u.id
       WHERE u.id = $1 AND u.role = 'developer' AND u.account_status = 'active'`,
      [developerId],
    );
    if (!core) fail(404, 'Developer not found.');

    const growthRows = await loadDemonstratedGrowth(client, developerId);
    const demonstratedSkills = [
      ...new Set([
        ...(growthRows.practiceSkills || []),
        ...growthRows.completions.filter(r => r.skill_name).map(r => r.skill_name),
      ]),
    ];

    const { rows: files } = await client.query(
      `SELECT ${FILE_SELECT} FROM profile_files
       WHERE user_id = $1 AND kind IN ('cv', 'certificate')
       ORDER BY created_at DESC`,
      [developerId],
    );

    const { rows: placement } = await client.query(
      `SELECT max(a.score)::int AS best_score
       FROM growth_attempts a
       JOIN growth_activities g ON g.id = a.activity_id
       WHERE a.user_id = $1 AND g.kind = 'assessment' AND a.status = 'passed'`,
      [developerId],
    );
    const bestScore = placement[0]?.best_score ?? null;

    const platformSkills = await loadPlatformSkills(client, developerId, core.career_path);

    const claimed = Array.isArray(core.skills) ? core.skills : [];
    return {
      developer: {
        id: core.id,
        firstName: core.first_name,
        lastName: core.last_name,
        name: `${core.first_name} ${core.last_name}`.trim(),
        email: core.email,
        preferredPosition: core.preferred_position || '',
        careerPath: core.career_path || '',
        location: core.location || '',
        bio: core.bio || '',
        phone: core.phone || '',
        education: core.education || [],
        skills: claimed,
        yearsExperience: core.years_experience ?? 0,
        weeklyHours: core.weekly_hours ?? null,
        availableFrom: core.available_from || '',
        github: core.github_url || '',
        linkedin: core.linkedin_url || '',
        portfolio: core.portfolio_url || '',
        verificationStatus: core.verification_status || 'draft',
        emailVerified: core.email_verified,
        overallLevel: bestScore == null ? null : overallLevel(Number(bestScore)),
        bestAssessmentScore: bestScore,
        challengesPassed: Number(growthRows.completionCount || 0),
      },
      skills: {
        claimed,
        demonstrated: demonstratedSkills,
        platform: platformSkills,
      },
      growth: {
        assessments: growthRows.placementRows.map(row => ({
          title: row.title,
          bestScore: row.best_score == null ? null : Number(row.best_score),
          careerPaths: row.career_paths || [],
        })),
        activities: growthRows.completions.slice(0, 12).map(row => ({
          kind: row.kind,
          title: row.title,
          skill: row.skill_name,
          score: row.score == null ? null : Number(row.score),
        })),
      },
      files,
      cv: {
        available: files.some(f => f.kind === 'cv'),
        fileId: files.find(f => f.kind === 'cv')?.id || null,
      },
    };
  } finally {
    client.release();
  }
}

export function createCompanyTalentRouter(pool) {
  const router = Router();
  router.use(authenticationRequired(pool), roleRequired('company'), requireCompanyPermission('talent:view'));

  router.get('/:developerId', async (req, res) => {
    if (!validId(req.params.developerId)) fail(404, 'Developer not found.');
    const companyId = req.user.companyAccess.companyId;
    res.json(await loadCompanyDeveloperProfile(pool, companyId, req.params.developerId));
  });

  router.get('/:developerId/cv', async (req, res) => {
    if (!validId(req.params.developerId)) fail(404, 'Developer not found.');
    const companyId = req.user.companyAccess.companyId;
    await assertCompanyTalentAccess(pool, companyId, req.params.developerId);
    const { rows } = await pool.query(
      `SELECT f.original_name, f.mime_type, f.content
       FROM profile_files f
       WHERE f.user_id = $1 AND f.kind = 'cv'
       ORDER BY f.created_at DESC
       LIMIT 1`,
      [req.params.developerId],
    );
    if (!rows[0]) fail(404, 'No CV on file for this developer.');
    res.type(rows[0].mime_type).attachment(rows[0].original_name);
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.send(Buffer.from(rows[0].content));
  });

  return router;
}