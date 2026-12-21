import { Router } from 'express';
import { z } from 'zod';
import { authenticationRequired, roleRequired } from './auth.js';
import { requireCompanyPermission } from './company-access.js';
import { transaction } from './db.js';
import { fail, validate, validId } from './errors.js';
import { FIRST_SALARY_FEE, normalizeProjectType } from './marketplace.js';
import { computeProjectMatches } from './matching/run-match.js';
import { insertProjectMatchRun } from './matching/persist-run.js';
import { loadLastMatchRun } from './matching/last-run.js';
import { normalizeProjectMatchRow } from './matching/api/normalize-match.js';
import { analyzeProjectBrief, companyAiLimit, projectAnalysisInput } from './ai/company-workflows.js';
import { notifyProjectActivity } from './workflow-data.js';
import { createDeliveryRouter, loadEngagements, readCompanyDelivery, registerPhaseFeedback, sendCompanyProjectEvidence } from './project-delivery.js';
import { registerProjectEvaluations } from './project-performance.js';
import { registerCompanyCodeReviews } from './project-code-review.js';

const createSchema = z.object({
  title: z.string().trim().min(3).max(180),
  projectType: z.enum(['training', 'paid', 'hiring', 'Training Project', 'Paid Project', 'Hiring Challenge']),
  deliveryMode: z.enum(['solo', 'team']).default('solo'),
  careerPath: z.string().trim().max(120).default(''),
  skills: z.string().trim().max(500).default(''),
  description: z.string().trim().max(5000).default(''),
  functional: z.string().trim().max(5000).default(''),
  technical: z.string().trim().max(5000).default(''),
  deliverables: z.string().trim().max(5000).default(''),
  technologies: z.string().trim().max(500).default(''),
  difficulty: z.string().trim().max(40).default(''),
  budget: z.number().min(0).max(10000000).nullable().optional(),
  deadline: z.iso.date().nullable().default(null),
  durationWeeks: z.number().int().min(1).max(12).nullable().default(null),
  weeklyHours: z.number().int().min(1).max(80).nullable().default(null),
  draft: z.boolean().default(false),
  revision: z.number().int().nonnegative().optional(),
});

function splitList(value) {
  return [...new Set(String(value || '').split(/[,/\n]/).map(item => item.trim()).filter(Boolean))].slice(0, 12);
}

async function loadProject(client, companyId, projectId, lock = false) {
  if (!validId(projectId)) fail(404, 'Project not found.');
  const { rows } = await client.query(`SELECT p.*,p.deadline::text AS deadline FROM company_projects p
    WHERE id=$1 AND company_user_id=$2 ${lock ? 'FOR UPDATE' : ''}`, [projectId, companyId]);
  if (!rows[0]) fail(404, 'Project not found.');
  return rows[0];
}

function requireVerifiedCompany(req) {
  if (req.user.verificationStatus !== 'verified') fail(403, 'Verify your company before publishing or inviting developers.');
}

function validatePublication(brief) {
  if (!brief?.summary.trim() || !brief.career_path || !brief.skills.length || !brief.functional_requirements.trim()) {
    fail(400, 'Add a description, developer role, requested skills and functional requirements before publishing.');
  }
  if (brief.functional_requirements.split(/\r?\n/).filter(line => line.trim()).length > 20) {
    fail(400, 'Use at most 20 functional requirements, with one milestone per line.');
  }
}

async function saveBrief(client, projectId, data, brief) {
  const context = [data.title, data.description, data.functional, data.technical, data.deliverables, data.technologies].filter(Boolean).join('\n');
  await client.query(`INSERT INTO project_briefs(project_id,summary,career_path,skills,stack,difficulty,budget,context_text,functional_requirements,technical_requirements,deliverables)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(project_id) DO UPDATE SET
      summary=EXCLUDED.summary,career_path=EXCLUDED.career_path,skills=EXCLUDED.skills,stack=EXCLUDED.stack,difficulty=EXCLUDED.difficulty,
      budget=EXCLUDED.budget,context_text=EXCLUDED.context_text,functional_requirements=EXCLUDED.functional_requirements,
      technical_requirements=EXCLUDED.technical_requirements,deliverables=EXCLUDED.deliverables,updated_at=NOW()`,
  [projectId, brief.summary, data.careerPath, brief.skills, splitList(data.technologies), data.difficulty,
    normalizeProjectType(data.projectType) === 'paid' ? data.budget ?? null : null, context, data.functional, data.technical, data.deliverables]);
  await client.query('DELETE FROM project_milestones WHERE project_id=$1', [projectId]);
  for (const [index, line] of brief.milestones.entries()) {
    await client.query('INSERT INTO project_milestones(project_id,position,title,description) VALUES($1,$2,$3,$4)',
      [projectId, index + 1, line.slice(0, 180), line]);
  }
}

function formBrief(data) {
  const milestones = data.functional.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 20);
  return { summary: data.description, skills: splitList(data.skills), milestones };
}

async function projectView(client, project) {
  const brief = (await client.query('SELECT * FROM project_briefs WHERE project_id=$1', [project.id])).rows[0] || null;
  const milestones = (await client.query('SELECT * FROM project_milestones WHERE project_id=$1 ORDER BY position', [project.id])).rows;
  const matches = (await client.query(`SELECT m.*, CASE WHEN m.status='invited' AND m.expires_at<=NOW() THEN 'expired' ELSE m.status END AS status,
    u.first_name, u.last_name, d.career_path, d.skills, d.weekly_hours
    FROM project_matches m JOIN users u ON u.id=m.developer_id JOIN developer_profiles d ON d.user_id=m.developer_id
    WHERE m.project_id=$1 ORDER BY m.rank`, [project.id])).rows;
  const submissions = (await client.query(`SELECT s.* FROM phase_submissions s JOIN project_matches m ON m.id=s.match_id
    JOIN project_milestones phase ON phase.id=s.milestone_id AND phase.project_id=m.project_id
    WHERE m.project_id=$1 AND m.status IN ('accepted','selected','hired')`, [project.id])).rows;
  const hires = (await client.query('SELECT * FROM project_hires WHERE project_id=$1', [project.id])).rows;
  const lastMatchRun = await loadLastMatchRun(client, project.id);
  return {
    project,
    brief,
    milestones,
    matches: matches.map(normalizeProjectMatchRow),
    submissions,
    hires,
    lastMatchRun,
  };
}

export function createCompanyProjectRouter(pool, workflowAi = {}) {
  const router = Router();
  router.use(authenticationRequired(pool), roleRequired('company'));

  router.get('/', requireCompanyPermission('projects:view'), async (req, res) => {
    const { rows } = await pool.query('SELECT p.*,p.deadline::text AS deadline FROM company_projects p WHERE company_user_id=$1 ORDER BY created_at DESC', [req.user.companyAccess.companyId]);
    res.json({ items: rows });
  });

  router.get('/hires', requireCompanyPermission('hiring:manage'), async (req, res) => {
    const { rows } = await pool.query(`SELECT h.*, p.title, u.first_name, u.last_name
      FROM project_hires h JOIN company_projects p ON p.id=h.project_id JOIN users u ON u.id=h.developer_id
      WHERE p.company_user_id=$1 ORDER BY h.created_at DESC`, [req.user.companyAccess.companyId]);
    res.json({ items: rows });
  });

  router.post('/analyze-brief', requireCompanyPermission('projects:manage'), companyAiLimit(workflowAi.limit), async (req, res) => {
    if (req.user.verificationStatus !== 'verified') fail(403, 'Verify your company before using AI brief analysis.');
    const brief = validate(projectAnalysisInput, req.body);
    res.json(await analyzeProjectBrief(brief, workflowAi.model));
  });

  router.post('/', requireCompanyPermission('projects:manage'), async (req, res) => {
    const data = validate(createSchema, req.body);
    if (!data.draft) {
      requireVerifiedCompany(req);
      validatePublication({ summary: data.description, career_path: data.careerPath, skills: splitList(data.skills), functional_requirements: data.functional });
    }
    const brief = formBrief(data);
    const created = await transaction(pool, async client => {
      const { rows } = await client.query(`INSERT INTO company_projects(company_user_id,title,project_type,delivery_mode,status,created_by,deadline,duration_weeks,weekly_hours,published_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $5='ready' THEN NOW() END) RETURNING *,deadline::text AS deadline`,
      [req.user.companyAccess.companyId, data.title, normalizeProjectType(data.projectType), data.deliveryMode, data.draft ? 'draft' : 'ready',
        req.user.id, data.deadline, data.durationWeeks, data.weeklyHours]);
      await saveBrief(client, rows[0].id, data, brief);
      return projectView(client, rows[0]);
    });
    res.status(201).json(created);
  });

  router.get('/:id', requireCompanyPermission('projects:view'), async (req, res) => {
    const view = await transaction(pool, async client => projectView(client, await loadProject(client, req.user.companyAccess.companyId, req.params.id)));
    res.json(view);
  });

  router.put('/:id', requireCompanyPermission('projects:manage'), async (req, res) => {
    const data = validate(createSchema, req.body);
    const view = await transaction(pool, async client => {
      const project = await loadProject(client, req.user.companyAccess.companyId, req.params.id, true);
      if (project.status !== 'draft') fail(409, 'Only drafts can be edited.');
      if (data.revision !== project.draft_revision) fail(409, 'This draft changed. Reload it before saving.');
      const { rows } = await client.query(`UPDATE company_projects SET title=$2,project_type=$3,delivery_mode=$4,deadline=$5,duration_weeks=$6,
        weekly_hours=$7,draft_revision=draft_revision+1 WHERE id=$1 RETURNING *,deadline::text AS deadline`,
      [project.id, data.title, normalizeProjectType(data.projectType), data.deliveryMode, data.deadline, data.durationWeeks, data.weeklyHours]);
      await saveBrief(client, project.id, data, formBrief(data));
      return projectView(client, rows[0]);
    });
    res.json(view);
  });

  router.delete('/:id', requireCompanyPermission('projects:manage'), async (req, res) => {
    await transaction(pool, async client => {
      const project = await loadProject(client, req.user.companyAccess.companyId, req.params.id, true);
      if (project.status !== 'draft') fail(409, 'Only drafts can be deleted.');
      await client.query('DELETE FROM company_projects WHERE id=$1', [project.id]);
    });
    res.status(204).end();
  });

  router.post('/:id/publish', requireCompanyPermission('projects:manage'), async (req, res) => {
    requireVerifiedCompany(req);
    const { revision } = validate(z.object({ revision: z.number().int().nonnegative() }), req.body);
    const view = await transaction(pool, async client => {
      const project = await loadProject(client, req.user.companyAccess.companyId, req.params.id, true);
      if (project.status === 'ready' && project.draft_revision === revision) return projectView(client, project);
      if (project.status !== 'draft' || revision !== project.draft_revision) fail(409, 'Reload the draft before publishing.');
      const brief = (await client.query('SELECT * FROM project_briefs WHERE project_id=$1', [project.id])).rows[0];
      validatePublication(brief);
      const { rows } = await client.query("UPDATE company_projects SET status='ready',published_at=NOW() WHERE id=$1 RETURNING *,deadline::text AS deadline", [project.id]);
      return projectView(client, rows[0]);
    });
    res.json(view);
  });

  router.post('/:id/match', requireCompanyPermission('projects:manage'), async (req, res) => {
    requireVerifiedCompany(req);
    const companyId = req.user.companyAccess.companyId;
    const projectId = req.params.id;
    const previewClient = await pool.connect();
    let projectSnapshot;
    let brief;
    try {
      projectSnapshot = await loadProject(previewClient, companyId, projectId);
      if (!['ready', 'matched'].includes(projectSnapshot.status)) {
        fail(409, 'Matching requires a published project with no invitations sent.');
      }
      brief = (await previewClient.query('SELECT * FROM project_briefs WHERE project_id=$1', [projectId])).rows[0];
      if (!brief) fail(400, 'Add a project brief before matching.');
    } finally {
      previewClient.release();
    }

    const computed = await computeProjectMatches(pool, { project: projectSnapshot, brief });

    async function recordFailedRun(message) {
      await transaction(pool, async client => {
        await insertProjectMatchRun(client, projectSnapshot.id, {
          ...computed.run,
          executionStatus: 'failed',
          aiSucceeded: false,
          strategyApplied: computed.run?.strategyApplied || 'algorithm',
        }, {
          durationMs: computed.durationMs,
          startedAt: computed.startedAt,
          finishedAt: computed.finishedAt,
          errorMessage: message,
        });
      });
    }

    if (!computed.ok) {
      await recordFailedRun(computed.message);
      fail(409, computed.message);
    }
    if (!computed.matches.length) {
      const message = 'No verified developers are available to match yet.';
      await recordFailedRun(message);
      fail(409, message);
    }

    const view = await transaction(pool, async client => {
      const project = await loadProject(client, companyId, projectId, true);
      if (!['ready', 'matched'].includes(project.status)) fail(409, 'Matching requires a published project with no invitations sent.');
      const matches = computed.matches;

      await client.query('DELETE FROM project_matches WHERE project_id=$1 AND status=$2', [project.id, 'proposed']);
      for (const match of matches) {
        const legacyBreakdown = {
          ...match.breakdown,
          shortlist: match.candidateEvidence?.matching?.shortlistBreakdown || {},
        };
        await client.query(
          `INSERT INTO project_matches(project_id,developer_id,rank,total_score,breakdown,reasons,candidate_evidence)
           VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [
            project.id,
            match.developerId,
            match.rank,
            match.totalScore,
            JSON.stringify(legacyBreakdown),
            match.reasons,
            JSON.stringify(match.candidateEvidence),
          ],
        );
      }
      await insertProjectMatchRun(client, project.id, computed.run, {
        durationMs: computed.durationMs,
        startedAt: computed.startedAt,
        finishedAt: computed.finishedAt,
      });
      await client.query("UPDATE company_projects SET status='matched' WHERE id=$1", [project.id]);
      return projectView(client, { ...project, status: 'matched' });
    });
    res.json(view);
  });

  router.post('/:id/invites', requireCompanyPermission('projects:manage'), async (req, res) => {
    requireVerifiedCompany(req);
    const ids = validate(z.object({ assignmentIds: z.array(z.string().uuid()).max(4).default([]) }), req.body).assignmentIds;
    const view = await transaction(pool, async client => {
      const project = await loadProject(client, req.user.companyAccess.companyId, req.params.id, true);
      if (!['matched', 'active'].includes(project.status)) fail(409, 'Generate matches before sending invitations.');
      const { rows } = await client.query(`SELECT m.id,m.status,m.developer_id FROM project_matches m
        JOIN users u ON u.id=m.developer_id AND u.account_status='active'
        JOIN account_verifications v ON v.user_id=m.developer_id AND v.status='verified'
        WHERE m.project_id=$1 AND (cardinality($2::uuid[])=0 OR m.id=ANY($2::uuid[]))`, [project.id, ids]);
      if (ids.length && rows.length !== new Set(ids).size) fail(404, 'A selected match is unavailable for this project.');
      const proposed = rows.filter(row => row.status === 'proposed');
      if (!proposed.length) return projectView(client, project);
      await client.query("UPDATE project_matches SET status='invited',invited_at=NOW(),expires_at=NOW()+INTERVAL '7 days' WHERE id=ANY($1::uuid[])", [proposed.map(row=>row.id)]);
      for (const row of proposed) await notifyProjectActivity(client,{
        user:row.developer_id,key:'project-invited:'+row.id,message:'Project invitation for '+project.title+'.',href:'/developer/projects',
      });
      await client.query("UPDATE company_projects SET status='active' WHERE id=$1", [project.id]);
      return projectView(client, { ...project, status: 'active' });
    });
    res.json(view);
  });

  router.get('/:id/delivery', requireCompanyPermission('evaluations:manage'), async (req, res) => {
    const project = await loadProject(pool, req.user.companyAccess.companyId, req.params.id);
    res.json(await readCompanyDelivery(pool, project));
  });

  router.get('/:id/evidence/:fileId', requireCompanyPermission('evaluations:manage'), async (req, res) => {
    const project = await loadProject(pool, req.user.companyAccess.companyId, req.params.id);
    const inline = req.query.view === 'inline' || req.query.inline === '1';
    await sendCompanyProjectEvidence(pool, res, project.id, req.params.fileId, { inline });
  });

  router.post('/:id/assignments/:assignmentId/eliminate', requireCompanyPermission('projects:manage'), async (req, res) => {
    const view = await transaction(pool, async client => {
      const project = await loadProject(client, req.user.companyAccess.companyId, req.params.id, true);
      if (!validId(req.params.assignmentId)) fail(404, 'Match not found.');
      if (project.delivery_mode !== 'solo') fail(400, 'A team project keeps the group together. Solo projects eliminate after a phase.');
      const { rowCount } = await client.query(`UPDATE project_matches SET status='eliminated' WHERE id=$1 AND project_id=$2
        AND status IN ('invited','accepted') AND NOT EXISTS(SELECT 1 FROM project_evaluations WHERE match_id=$1)`, [req.params.assignmentId, project.id]);
      if (!rowCount) fail(404, 'Match not found.');
      return projectView(client, project);
    });
    res.json(view);
  });

  router.post('/:id/assignments/:assignmentId/feedback', requireCompanyPermission('evaluations:manage'), async (req, res) => {
    const data = validate(z.object({ milestoneId: z.string().uuid(), feedback: z.string().trim().min(2).max(5000),
      accept: z.boolean().default(false), version: z.number().int().positive().optional() }), req.body);
    if (!validId(req.params.assignmentId)) fail(404, 'Submission not found.');
    const view = await transaction(pool, async client => {
      const project = await loadProject(client, req.user.companyAccess.companyId, req.params.id, true);
      await registerPhaseFeedback(client, project, req.params.assignmentId, data);
      return projectView(client, project);
    });
    res.json(view);
  });
  registerProjectEvaluations(router, pool, loadProject);
  registerCompanyCodeReviews(router, pool, loadProject);

  router.post('/:id/hires', requireCompanyPermission('hiring:manage'), async (req, res) => {
    const {rows:[schema]}=await pool.query("SELECT to_regclass('public.hiring_offers') IS NOT NULL AS available");
    if (schema.available) fail(409, 'Record hires from the accepted offer in Hiring.');
    const data = validate(z.object({ developerId: z.string().uuid(), salary: z.number().min(0).max(10000000) }), req.body);
    const view = await transaction(pool, async client => {
      const project = await loadProject(client, req.user.companyAccess.companyId, req.params.id);
      const match = (await client.query("SELECT * FROM project_matches WHERE project_id=$1 AND developer_id=$2 AND status IN ('accepted','selected','invited')", [project.id, data.developerId])).rows[0];
      if (!match) fail(409, 'Hire someone who was matched to this project.');
      const fee = Math.round(data.salary * FIRST_SALARY_FEE) / 100;
      await client.query(`INSERT INTO project_hires(project_id,developer_id,salary,fee_percent,fee_amount) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(project_id,developer_id) DO UPDATE SET salary=EXCLUDED.salary,fee_amount=EXCLUDED.fee_amount`, [project.id, data.developerId, data.salary, FIRST_SALARY_FEE, fee]);
      await client.query("UPDATE project_matches SET status='hired' WHERE id=$1", [match.id]);
      await client.query("UPDATE company_projects SET status='closed' WHERE id=$1", [project.id]);
      return projectView(client, { ...project, status: 'closed' });
    });
    res.json(view);
  });

  return router;
}

export function createEngagementRouter(pool,github) {
  const router = Router();
  router.use(authenticationRequired(pool), roleRequired('developer'));
  router.get('/', async (req, res) => res.json(await loadEngagements(pool, req.user.id)));
  router.use(createDeliveryRouter(pool,github));
  return router;
}
