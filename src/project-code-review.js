import { z } from 'zod';
import { requireCompanyPermission } from './company-access.js';
import { transaction } from './db.js';
import { fail, validate, validId } from './errors.js';
import { notifyProjectActivity } from './workflow-data.js';

const fields = 'match_id,begins_at,meeting_url,status,revision,submission_ids';
const revision = z.number().int().nonnegative();
const requestReview = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('request'), revision,
    beginsAt: z.iso.datetime(),
    meetingUrl: z.string().trim().max(2048).refine(value => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    }, 'Enter an HTTPS meeting link.'),
  }),
  z.object({ action: z.literal('complete'), revision }),
]);
const replySchema = z.object({ action: z.enum(['confirm', 'reschedule']), revision });

export async function codeReviewAvailable(client) {
  const { rows: [row] } = await client.query("SELECT to_regclass('public.project_code_reviews') IS NOT NULL AS available");
  return row.available;
}

export async function readCodeReviews(client, matchIds) {
  if (!matchIds.length || !(await codeReviewAvailable(client))) return [];
  const { rows } = await client.query('SELECT ' + fields + ' FROM project_code_reviews WHERE match_id=ANY($1::uuid[])', [matchIds]);
  return rows;
}

export async function invalidateCodeReview(client, matchId) {
  if (!(await codeReviewAvailable(client))) return;
  await client.query("UPDATE project_code_reviews SET status='superseded',revision=revision+1,updated_at=NOW() WHERE match_id=$1 AND status<>'superseded'", [matchId]);
}

export async function loadMilestoneEvidence(client, projectId, matchId) {
  const { rows } = await client.query(`SELECT p.id AS milestone_id,s.id AS submission_id,s.status,
    latest.id AS version_id,latest.version,
    CASE WHEN project.deadline IS NOT NULL AND submitted.first_submitted_at IS NOT NULL AND NOT submitted.contains_legacy
      THEN (submitted.first_submitted_at AT TIME ZONE 'Asia/Amman')::date <= project.deadline END AS on_time
    FROM project_milestones p JOIN company_projects project ON project.id=p.project_id
    LEFT JOIN phase_submissions s ON s.milestone_id=p.id AND s.match_id=$2
    LEFT JOIN LATERAL (SELECT id,version FROM project_submission_versions WHERE submission_id=s.id ORDER BY version DESC LIMIT 1) latest ON true
    LEFT JOIN LATERAL (SELECT min(submitted_at) AS first_submitted_at,bool_or(legacy) AS contains_legacy FROM project_submission_versions WHERE submission_id=s.id) submitted ON true
    WHERE p.project_id=$1 ORDER BY p.position`, [projectId, matchId]);
  return rows;
}

export const milestonesReady = evidence => evidence.length > 0 && evidence.every(phase => ['submitted', 'accepted'].includes(phase.status));
const evidenceIds = evidence => evidence.map(phase => phase.version_id || phase.submission_id);
const sameEvidence = (review, evidence) => review.submission_ids.length === evidence.length &&
  evidenceIds(evidence).every(id => review.submission_ids.includes(id));

export async function requireCompletedCodeReview(client, matchId, evidence) {
  if (!(await codeReviewAvailable(client))) return;
  const [meeting] = await readCodeReviews(client, [matchId]);
  if (meeting?.status !== 'completed' || !sameEvidence(meeting, evidence)) {
    fail(409, 'Complete the final code review for these milestone submissions before publishing the evaluation.');
  }
}

async function currentReview(client, matchId, expectedRevision) {
  if (!(await codeReviewAvailable(client))) fail(503, 'Project code reviews require the latest database migration.');
  const { rows: [review] } = await client.query('SELECT ' + fields + ' FROM project_code_reviews WHERE match_id=$1', [matchId]);
  if ((review?.revision ?? 0) !== expectedRevision) fail(409, 'The code review changed. Reload it before continuing.');
  const { rowCount } = await client.query('SELECT 1 FROM project_evaluations WHERE match_id=$1', [matchId]);
  if (rowCount) fail(409, 'The final evaluation has already been published.');
  return review;
}

async function updateStatus(client, matchId, status) {
  const { rows: [review] } = await client.query(`UPDATE project_code_reviews SET status=$2,revision=revision+1,updated_at=NOW()
    WHERE match_id=$1 RETURNING ${fields}`, [matchId, status]);
  return review;
}

export function registerCompanyCodeReviews(router, pool, loadProject) {
  router.post('/:id/assignments/:assignmentId/code-review', requireCompanyPermission('evaluations:manage'), async (req, res) => {
    if (!validId(req.params.assignmentId)) fail(404, 'Assignment not found.');
    const data = validate(requestReview, req.body);
    const review = await transaction(pool, async client => {
      const project = await loadProject(client, req.user.companyAccess.companyId, req.params.id, true);
      const { rows: [match] } = await client.query(`SELECT id,developer_id FROM project_matches
        WHERE id=$1 AND project_id=$2 AND status IN ('accepted','selected','hired')`, [req.params.assignmentId, project.id]);
      if (!match) fail(404, 'Assignment not found.');
      const current = await currentReview(client, match.id, data.revision);
      const evidence = await loadMilestoneEvidence(client, project.id, match.id);
      if (!milestonesReady(evidence)) fail(409, 'Wait for all milestone submissions before requesting the final code review.');
      if (data.action === 'complete') {
        if (current?.status !== 'confirmed' || !sameEvidence(current, evidence)) {
          fail(409, 'The developer must confirm the meeting for the current submissions.');
        }
        if (new Date(current.begins_at).getTime() > Date.now()) fail(409, 'Mark the review complete after the meeting starts.');
        return updateStatus(client, match.id, 'completed');
      }
      if (current?.status === 'completed') fail(409, 'The code review has already been completed.');
      if (Date.parse(data.beginsAt) <= Date.now()) fail(400, 'Choose a meeting time in the future.');
      const { rows: [scheduled] } = await client.query(`INSERT INTO project_code_reviews
        (match_id,requested_by,begins_at,meeting_url,submission_ids,status,revision)
        VALUES($1,$2,$3,$4,$5,'requested',1)
        ON CONFLICT(match_id) DO UPDATE SET requested_by=EXCLUDED.requested_by,begins_at=EXCLUDED.begins_at,
          meeting_url=EXCLUDED.meeting_url,submission_ids=EXCLUDED.submission_ids,status='requested',
          revision=project_code_reviews.revision+1,updated_at=NOW() RETURNING ${fields}`,
      [match.id, req.user.id, data.beginsAt, data.meetingUrl, evidenceIds(evidence)]);
      await notifyProjectActivity(client,{user:match.developer_id,key:'code-review:'+match.id+':'+scheduled.revision,
        message:'Final code review requested for '+project.title+'.',href:'/developer/projects/'+match.id});
      return scheduled;
    });
    res.json({ review });
  });
}

export async function respondToCodeReview(client, item, body) {
  const data = validate(replySchema, body);
  if (!['accepted', 'selected', 'hired'].includes(item.status)) fail(404, 'Code review not found.');
  const current = await currentReview(client, item.id, data.revision);
  if (!current || !['requested', 'confirmed'].includes(current.status)) fail(409, 'This meeting is no longer open for replies.');
  if (data.action === 'confirm') {
    if (current.status === 'confirmed') return current;
    if (new Date(current.begins_at).getTime() <= Date.now()) fail(409, 'This meeting time has passed. Request a new time.');
  }
  const confirmed = data.action === 'confirm';
  const meeting = await updateStatus(client, item.id, confirmed ? 'confirmed' : 'reschedule-requested');
  await notifyProjectActivity(client,{user:item.company_user_id,company:item.company_user_id,
    key:'code-review:'+item.id+':'+meeting.revision, message:confirmed
      ? 'Developer confirmed the final code review for '+item.title+'.'
      : 'Developer requested a new code review time for '+item.title+'.',
    href:'/company/projects/'+item.project_id+'/evaluation'+'?assignment='+item.id},['Admin','Evaluator']);
  return meeting;
}
