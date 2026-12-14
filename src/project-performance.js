import { Router } from 'express';
import { z } from 'zod';
import { authenticationRequired, roleRequired } from './auth.js';
import { requireCompanyPermission } from './company-access.js';
import { transaction } from './db.js';
import { fail, validate, validId } from './errors.js';
import { overallLevel } from './growth-grading.js';
import { evaluationRubric,readSettings } from './platform-settings.js';
import { notifyProjectActivity } from './workflow-data.js';

const reviewSchema = z.object({
  rubricVersion: z.number().int(),
  scores: z.record(z.string(), z.number().int().min(1).max(5)),
  submissionIds: z.array(z.string().uuid()).min(1).max(20),
  feedback: z.string().trim().min(3).max(5000),
  outcome: z.enum(['completed', 'not-completed']),
});
const round = value => Math.round(value * 100) / 100;
const average = values => values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
const percentage = values => average(values.map(value => value ? 100 : 0));
const scored = entries => entries.flatMap(entry => entry.score == null ? [] : [Number(entry.score)]);

export function progressionScore(placement, challenge, internalProject, evaluation, reliability) {
  if (placement == null) return null;
  const evidence = [[placement, 40], [challenge, 20], [internalProject, 15], [evaluation, 15], [reliability, 10]]
    .filter(([score]) => score != null);
  return round(evidence.reduce((sum, [score, weight]) => sum + score * weight, 0) /
    evidence.reduce((sum, [, weight]) => sum + weight, 0));
}

export function registerProjectEvaluations(router, pool, loadProject) {
  router.get('/:id/rubric', requireCompanyPermission('evaluations:manage'), async (req, res) => {
    await loadProject(pool, req.user.companyAccess.companyId, req.params.id);
    res.json({ rubric:evaluationRubric(await readSettings(pool)) });
  });

  router.post('/:id/assignments/:assignmentId/evaluation', requireCompanyPermission('evaluations:manage'), async (req, res) => {
    const matchId = req.params.assignmentId;
    if (!validId(matchId)) fail(404, 'Assignment not found.');
    const data = validate(reviewSchema, req.body);
    const evaluation = await transaction(pool, async client => {
      const project = await loadProject(client, req.user.companyAccess.companyId, req.params.id, true);
      const { rows:[assignment] } = await client.query(`SELECT developer_id FROM project_matches WHERE id=$1 AND project_id=$2
        AND status IN ('accepted','selected','hired')`, [matchId, project.id]);
      const rubric=evaluationRubric(await readSettings(client));
      if (Object.keys(data.scores).length !== rubric.criteria.length || !rubric.criteria.every(({key})=>Object.hasOwn(data.scores,key))) {
        fail(400,'Enter a score from 1 to 5 for each rubric criterion.');
      }
      if (!assignment) fail(404, 'Assignment not found.');
      const { rows: [previous] } = await client.query(`SELECT match_id,rubric_version,scores,submission_evidence,feedback,score,outcome,
        requirements_accuracy,on_time,published_at FROM project_evaluations WHERE match_id=$1`, [matchId]);
      if (previous) {
        if (previous.outcome === data.outcome && previous.feedback === data.feedback &&
            previous.rubric_version === data.rubricVersion &&
            rubric.criteria.every(({ key }) => previous.scores[key] === data.scores[key]) &&
            evidenceMatches(previous.submission_evidence, data.submissionIds)) return previous;
        fail(409, 'A final evaluation has already been published for this developer.');
      }
      if (data.rubricVersion !== rubric.version) fail(409, 'The rubric changed. Reload it before evaluating.');
      const { rows: evidence } = await client.query(`SELECT p.id AS milestone_id,s.id AS submission_id,s.status,
        latest.id AS version_id,latest.version,
        CASE WHEN project.deadline IS NOT NULL AND submitted.first_submitted_at IS NOT NULL AND NOT submitted.contains_legacy
          THEN (submitted.first_submitted_at AT TIME ZONE 'Asia/Amman')::date <= project.deadline END AS on_time
        FROM project_milestones p JOIN company_projects project ON project.id=p.project_id
        LEFT JOIN phase_submissions s ON s.milestone_id=p.id AND s.match_id=$2
        LEFT JOIN LATERAL (SELECT id,version FROM project_submission_versions WHERE submission_id=s.id ORDER BY version DESC LIMIT 1) latest ON true
        LEFT JOIN LATERAL (SELECT min(submitted_at) AS first_submitted_at,bool_or(legacy) AS contains_legacy FROM project_submission_versions WHERE submission_id=s.id) submitted ON true
        WHERE p.project_id=$1 ORDER BY p.position`, [project.id, matchId]);
      if (!evidence.length || evidence.some(phase => !['submitted','accepted'].includes(phase.status))) {
        fail(409, 'All milestones must have a submission ready for review before final evaluation.');
      }
      if (!evidenceMatches(evidence, data.submissionIds)) fail(409, 'A submission has changed. Refresh and review its latest version.');
      const score = round(rubric.criteria.reduce((sum, { key, weight }) => sum + data.scores[key] * weight / 5, 0));
      const requirementsAccuracy = data.scores.requirementsUnderstanding * 20;
      const onTime = evidence.some(phase => phase.on_time === null) ? null : evidence.every(phase => phase.on_time);
      const { rows: [saved] } = await client.query(`INSERT INTO project_evaluations(match_id,reviewer_id,rubric_version,rubric,scores,feedback,
        submission_evidence,score,requirements_accuracy,on_time,outcome) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        RETURNING match_id,rubric_version,scores,feedback,score,requirements_accuracy,on_time,outcome,published_at`,
      [matchId, req.user.id, rubric.version, JSON.stringify(rubric), JSON.stringify(data.scores), data.feedback, JSON.stringify(evidence),
        score, requirementsAccuracy, onTime, data.outcome]);
      await notifyProjectActivity(client,{user:assignment.developer_id,key:'evaluation:'+matchId,
        message:'Evaluation published for '+project.title+'.',href:'/developer/projects/'+matchId});
      return saved;
    });
    res.json({ evaluation });
  });
}

function evidenceMatches(evidence, ids) {
  const selected = new Set(ids);
  return evidence.length === ids.length && selected.size === ids.length &&
    evidence.every(item => selected.has(item.version_id || item.submission_id));
}

export async function scorecard(client, developerId) {
  if (!validId(developerId)) fail(404, 'Developer not found.');
  const settings = await readSettings(client);
  const { rows: [developer] } = await client.query(`SELECT u.id,trim(concat(u.first_name,' ',u.last_name)) AS name,d.career_path,u.account_status,
    coalesce(v.status,'draft') AS verification_status FROM developer_profiles d JOIN users u ON u.id=d.user_id
    LEFT JOIN account_verifications v ON v.user_id=u.id WHERE d.user_id=$1`, [developerId]);
  if (!developer) fail(404, 'Developer not found.');
  const { rows: evaluations } = await client.query(`SELECT e.match_id,p.title,e.score,e.requirements_accuracy,e.on_time,e.outcome,e.feedback,e.published_at
    FROM project_evaluations e JOIN project_matches m ON m.id=e.match_id JOIN company_projects p ON p.id=m.project_id
    WHERE m.developer_id=$1 ORDER BY e.published_at DESC,e.match_id`, [developerId]);
  const { rows: placements } = await client.query(`SELECT v.title,t.score,coalesce(t.submitted_at,t.started_at) AS date,v.career_paths
    FROM growth_attempts t JOIN growth_activities a ON a.id=t.activity_id
    JOIN growth_activity_versions v ON v.activity_id=t.activity_id AND v.version=t.version
    WHERE t.user_id=$1 AND a.kind='assessment' AND t.status='passed' AND t.score IS NOT NULL
    ORDER BY date DESC,t.id`, [developerId]);
  const { rows: internalProjects } = await client.query(`SELECT v.title,t.score,c.completed_at FROM growth_completions c
    JOIN growth_attempts t ON t.id=c.attempt_id JOIN growth_activities a ON a.id=c.activity_id
    JOIN growth_activity_versions v ON v.activity_id=t.activity_id AND v.version=t.version
    WHERE c.user_id=$1 AND a.kind='project' ORDER BY c.completed_at DESC`, [developerId]);
  const { rows: skills } = await client.query(`SELECT s.id, s.name, count(c.activity_id)::int AS earned,
    avg(t.score)::float AS average_score
    FROM growth_skills s
    LEFT JOIN growth_activities a ON a.skill_id=s.id AND a.kind='challenge'
    LEFT JOIN growth_completions c ON c.activity_id=a.id AND c.user_id=$1
    LEFT JOIN growth_attempts t ON t.id=c.attempt_id
    WHERE s.status='published' AND $2=ANY(s.career_paths)
    GROUP BY s.id,s.name ORDER BY s.name`, [developerId, developer.career_path || '']);
  const { rows: badgeHistory } = await client.query(`SELECT action,evaluation_match_id,reason,created_at
    FROM performance_badge_events WHERE developer_id=$1 ORDER BY id DESC`, [developerId]);
  const badge = badgeHistory[0]?.action === 'award' ? badgeHistory[0] : null;
  const currentScores = placements.filter(entry => entry.career_paths.includes(developer.career_path)).map(entry => Number(entry.score));
  const dated = evaluations.filter(entry => entry.on_time !== null);
  const completionRate = percentage(evaluations.map(entry => entry.outcome === 'completed'));
  const onTimeRate = percentage(dated.map(entry => entry.on_time));
  const reliability = average([completionRate, onTimeRate].filter(value => value !== null));
  const placementScore = currentScores.length ? Math.max(...currentScores) : null;
  const evaluationScore = average(scored(evaluations));
  const internalScore = average(scored(internalProjects));
  const challengeScore = average(skills.flatMap(skill => skill.average_score == null ? [] : [skill.average_score]));
  const overallScore = progressionScore(placementScore, challengeScore, internalScore, evaluationScore, reliability);
  const projectPerformance = average([...scored(internalProjects), ...scored(evaluations)]);
  const eligibleEvaluations = evaluations.filter(entry => entry.outcome === 'completed').map(entry => entry.match_id);
  const badgeChecks = {
    accountVerified: developer.verification_status === 'verified',
    assessmentPassed: placementScore !== null,
    internalProjects: internalProjects.length >= settings.badgeInternalProjects,
    reliability: reliability !== null && reliability >= settings.badgeReliability,
    projectPerformance: projectPerformance !== null && projectPerformance >= settings.badgeProjectPerformance,
    pathSkills: skills.length > 0 && skills.every(skill => skill.earned > 0),
    companyEvaluations: evaluations.length >= settings.badgeCompanyEvaluations,
    goodStanding: developer.account_status === 'active',
  };
  const badgeEligibility = {
    eligible: Object.values(badgeChecks).every(Boolean) && eligibleEvaluations.length > 0,
    checks: badgeChecks,
    thresholds:{internalProjects:settings.badgeInternalProjects,companyEvaluations:settings.badgeCompanyEvaluations,
      reliability:settings.badgeReliability,projectPerformance:settings.badgeProjectPerformance},
  };
  return {
    developer,
    metrics: {
      reviewed: evaluations.length,
      completed: evaluations.filter(entry => entry.outcome === 'completed').length,
      completionRate,
      onTimeRate,
      datedReviews: dated.length,
      reliability,
      requirementsAccuracy: average(evaluations.map(entry => Number(entry.requirements_accuracy))),
      averageScore: evaluationScore,
      projectPerformance,
      placementScore,
      placementLevel: placementScore === null ? null : overallLevel(placementScore),
      overallScore,
      overallLevel: overallScore === null ? null : overallLevel(overallScore),
    },
    levelHistory: placements.map(({ title, score, date, career_paths }) => ({ title, score: Number(score), level: overallLevel(Number(score)), date, careerPaths: career_paths })),
    evaluations, internalProjects, badge, badgeHistory, badgeEligibility,
  };
}

export function createDeveloperPerformanceRouter(pool) {
  const router = Router();
  router.use(authenticationRequired(pool), roleRequired('developer'));
  router.get('/', async (req, res) => res.json(await scorecard(pool, req.user.id)));
  return router;
}

export function createAdminPerformanceRouter(pool) {
  const router = Router();
  router.use(authenticationRequired(pool), roleRequired('admin'));
  router.get('/:id', async (req, res) => res.json(await scorecard(pool, req.params.id)));
  router.post('/:id/badge', async (req, res) => {
    const data = validate(z.discriminatedUnion('action', [
      z.object({ action: z.literal('award'), reason: z.string().trim().min(3).max(1000), evaluationId: z.string().uuid() }),
      z.object({ action: z.literal('revoke'), reason: z.string().trim().min(3).max(1000) }),
    ]), req.body);
    if (!validId(req.params.id)) fail(404, 'Developer not found.');
    const updated = await transaction(pool, async client => {
      const { rowCount } = await client.query('SELECT 1 FROM users WHERE id=$1 AND role=\'developer\' FOR UPDATE', [req.params.id]);
      if (!rowCount) fail(404, 'Developer not found.');
      const current = await scorecard(client, req.params.id);
      if (data.action === 'award') {
        if (current.badge) fail(409, 'This developer already holds the performance badge.');
        if (!current.badgeEligibility.eligible ||
            !current.evaluations.some(entry => entry.match_id === data.evaluationId && entry.outcome === 'completed')) {
          fail(400, 'The developer must meet the badge requirements and have a completed evaluation selected as evidence.');
        }
      } else if (!current.badge) {
        fail(409, 'This developer has no active performance badge.');
      }
      await client.query(`INSERT INTO performance_badge_events(developer_id,admin_id,evaluation_match_id,action,reason)
        VALUES($1,$2,$3,$4,$5)`, [req.params.id, req.user.id, data.evaluationId ?? current.badge?.evaluation_match_id ?? null, data.action, data.reason]);
      return scorecard(client, req.params.id);
    });
    res.json(updated);
  });
  return router;
}
