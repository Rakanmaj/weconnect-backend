import { Router } from 'express';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { transaction } from './db.js';
import { fail, validate, validId } from './errors.js';
import { detectType } from './profiles.js';
import { notifyProjectActivity } from './workflow-data.js';
import { readSourceZip,sourceZipLimit } from './github-archive.js';
import { reservePublication,publishSource,milestoneCollaborationAvailable } from './github-publishing.js';
import { inviteMilestoneCollaborator, milestoneShareTarget, milestoneShareTargets, reservePaidMilestoneShare } from './milestone-collaboration.js';
import { codeReviewAvailable, invalidateCodeReview, readCodeReviews, respondToCodeReview } from './project-code-review.js';

const deliveryStatuses = ['accepted', 'selected', 'hired'];
const assignmentSelect = `
  SELECT m.*, CASE WHEN m.status='invited' AND m.expires_at<=NOW() THEN 'expired' ELSE m.status END AS status,
    p.title,p.company_user_id,p.project_type,p.delivery_mode,p.status AS project_status,p.deadline::text AS deadline,
    (NOW() AT TIME ZONE 'Asia/Amman')::date>p.deadline AS is_late,c.company_name
  FROM project_matches m JOIN company_projects p ON p.id=m.project_id JOIN company_profiles c ON c.user_id=p.company_user_id
`;
const link = z.union([z.literal(''), z.url().max(2048).refine(value => URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol), 'Use an HTTP or HTTPS URL.')]);
function isGitHubRepository(value) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.origin === 'https://github.com' && !url.username && !url.password && !url.search
    && /^\/[a-z\d][a-z\d-]*\/[a-z\d_.-]+(?:\/|$)/i.test(url.pathname);
}

const progressSchema = z.object({
  revision: z.number().int().nonnegative(),
  checked: z.boolean(),
  summary: z.string().trim().max(10000),
  demoUrl: link,
  repositoryUrl: link,
});
const submitSchema = z.object({
  revision: z.number().int().nonnegative().optional(),
  summary: z.string().trim().min(5).max(10000).optional(),
});
const fileFields = 'id,milestone_id,submission_version_id,original_name,mime_type,byte_size';

async function assignment(client, id, userId, lock = false) {
  if (!validId(id)) fail(404, 'Assignment not found.');
  const args = [id, userId];
  if (lock) {
    await client.query(`SELECT p.id FROM company_projects p JOIN project_matches m ON m.project_id=p.id
      WHERE m.id=$1 AND m.developer_id=$2 AND m.status<>'proposed' FOR UPDATE OF p`, args);
  }
  const { rows } = await client.query(assignmentSelect + `WHERE m.id=$1 AND m.developer_id=$2 AND m.status<>'proposed' ${lock ? 'FOR UPDATE OF m' : ''}`, args);
  if (!rows[0]) fail(404, 'Assignment not found.');
  return rows[0];
}

export async function loadEngagements(client, userId) {
  const { rows: items } = await client.query(assignmentSelect + `
    WHERE m.developer_id=$1 AND m.status<>'proposed' ORDER BY m.created_at DESC`, [userId]);
  if (!items.length) return { items, milestones: [], submissions: [], evaluations: [] };
  const projectIds = [...new Set(items.map(item => item.project_id))];
  const activeIds = items.filter(item => deliveryStatuses.includes(item.status)).map(item => item.id);
  const { rows: milestones } = await client.query('SELECT * FROM project_milestones WHERE project_id=ANY($1::uuid[]) ORDER BY position', [projectIds]);
  const { rows: submissions } = await client.query(`SELECT s.* FROM phase_submissions s JOIN project_matches m ON m.id=s.match_id
    JOIN project_milestones p ON p.id=s.milestone_id AND p.project_id=m.project_id WHERE m.id=ANY($1::uuid[])`, [activeIds]);
  const { rows: evaluations } = await client.query('SELECT match_id,score,outcome FROM project_evaluations WHERE match_id=ANY($1::uuid[])', [activeIds]);
  return { items, milestones, submissions, evaluations };
}

async function loadWorkspace(client, id, userId, github) {
  const item = await assignment(client, id, userId);
  const { rows: [brief] } = await client.query(`SELECT summary,career_path,skills,stack,difficulty,budget,functional_requirements,technical_requirements,deliverables
    FROM project_briefs WHERE project_id=$1`, [item.project_id]);
  const { rows: phases } = await client.query(`SELECT p.id,p.title,p.description,p.position,
    d.revision,d.checked,COALESCE(d.summary,s.summary) AS summary,d.demo_url,d.repository_url,s.status AS submission_status,s.feedback
    FROM project_milestones p LEFT JOIN project_phase_progress d ON d.milestone_id=p.id AND d.match_id=$2
    LEFT JOIN phase_submissions s ON s.milestone_id=p.id AND s.match_id=$2 WHERE p.project_id=$1 ORDER BY p.position`, [item.project_id, item.id]);
  if (!deliveryStatuses.includes(item.status)) {
    return { item, brief, phases: phases.map(({ id, title, description, position }) => ({ id, title, description, position })), files: [], evaluation: null };
  }
  const { rows: files } = await client.query(`SELECT ${fileFields} FROM project_evidence_files WHERE match_id=$1 ORDER BY original_name,id`, [item.id]);
  const { rows: [evaluation] } = await client.query('SELECT score,outcome,feedback,published_at FROM project_evaluations WHERE match_id=$1', [item.id]);
  const [codeReview] = await readCodeReviews(client, [item.id]);
  const shareTargets=await milestoneCollaborationAvailable(client,github) ? await milestoneShareTargets(client,item) : null;
  return { item, brief, phases:phases.map(phase=>({
    ...phase, githubShare:shareTargets?.has(phase.id) ? {reason:shareTargets.get(phase.id).reason} : null,
  })), files, evaluation, codeReview: codeReview ?? null };
}

async function writablePhase(client, req) {
  const item = await assignment(client, req.params.id, req.user.id, true);
  if (!['accepted', 'selected'].includes(item.status) || item.project_status === 'closed') fail(409, 'This assignment is closed for delivery.');
  const milestoneId = req.params.milestoneId;
  if (!validId(milestoneId)) fail(404, 'Milestone not found.');
  const { rowCount } = await client.query('SELECT 1 FROM project_milestones WHERE id=$1 AND project_id=$2', [milestoneId, item.project_id]);
  if (!rowCount) fail(404, 'Milestone not found.');
  const { rows: [status] } = await client.query(`SELECT s.status,EXISTS(SELECT 1 FROM project_evaluations WHERE match_id=$1) AS evaluated
    FROM (SELECT 1) base LEFT JOIN phase_submissions s ON s.match_id=$1 AND s.milestone_id=$2`, [item.id, milestoneId]);
  if (status.evaluated || ['submitted','accepted'].includes(status.status)) fail(409, 'This milestone is locked. A reviewer can request a revision.');
  await client.query('INSERT INTO project_phase_progress(match_id,milestone_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [item.id, milestoneId]);
  const { rows: [draft] } = await client.query('SELECT * FROM project_phase_progress WHERE match_id=$1 AND milestone_id=$2', [item.id, milestoneId]);
  return { item, milestoneId, draft };
}

export async function registerPhaseFeedback(client, project, matchId, data) {
  const { rows: [submission] } = await client.query(`SELECT s.id,m.status AS assignment_status,
    (SELECT max(v.version) FROM project_submission_versions v WHERE v.submission_id=s.id) AS version
    FROM phase_submissions s JOIN project_matches m ON m.id=s.match_id
    JOIN project_milestones phase ON phase.id=s.milestone_id AND phase.project_id=m.project_id
    WHERE m.id=$1 AND phase.id=$2 AND m.project_id=$3`, [matchId, data.milestoneId, project.id]);
  if (!submission || !deliveryStatuses.includes(submission.assignment_status)) fail(404, 'Submission not found.');
  if (submission.version !== null && submission.version !== data.version) fail(409, 'Reload the current submission version before reviewing it.');
  const { rowCount } = await client.query('SELECT 1 FROM project_evaluations WHERE match_id=$1', [matchId]);
  if (rowCount) fail(409, 'A final evaluation has already been published for this assignment.');
  await client.query('UPDATE phase_submissions SET feedback=$2,status=$3,updated_at=NOW() WHERE id=$1',
    [submission.id, data.feedback, data.accept ? 'accepted' : 'revision']);
  if (!data.accept) await invalidateCodeReview(client, matchId);
}

export async function readCompanyDelivery(client, project) {
  const { rows: milestones } = await client.query('SELECT id,title,position FROM project_milestones WHERE project_id=$1 ORDER BY position', [project.id]);
  const { rows: assignments } = await client.query(`SELECT m.id,u.first_name,u.last_name,m.status
    FROM project_matches m JOIN users u ON u.id=m.developer_id
    WHERE m.project_id=$1 AND m.status IN ('accepted','selected','hired') ORDER BY m.rank`, [project.id]);
  const { rows: submissions } = await client.query(`SELECT s.id,s.match_id,s.milestone_id,s.status,s.summary,s.feedback,s.updated_at,
    v.id AS version_id,v.version,v.demo_url,v.submitted_at,v.checked,
    COALESCE(v.repository_url<>'',false) AS has_repository,
    CASE WHEN $2<>'paid' THEN v.repository_url END AS repository_url
    FROM phase_submissions s JOIN project_matches m ON m.id=s.match_id
    JOIN project_milestones phase ON phase.id=s.milestone_id AND phase.project_id=m.project_id
    LEFT JOIN LATERAL (SELECT id,version,demo_url,submitted_at,checked,repository_url FROM project_submission_versions WHERE submission_id=s.id ORDER BY version DESC LIMIT 1) v ON true
    WHERE m.project_id=$1 AND m.status IN ('accepted','selected','hired')`, [project.id, project.project_type]);
  const { rows: progress } = await client.query(`SELECT d.match_id,d.milestone_id,d.checked,d.updated_at
    FROM project_phase_progress d JOIN project_matches m ON m.id=d.match_id
    JOIN project_milestones phase ON phase.id=d.milestone_id AND phase.project_id=m.project_id
    WHERE m.project_id=$1 AND m.status IN ('accepted','selected','hired')`, [project.id]);
  const { rows: evaluations } = await client.query(`SELECT e.match_id,e.rubric_version,e.scores,e.feedback,e.score,e.requirements_accuracy,e.on_time,e.outcome,e.published_at
    FROM project_evaluations e JOIN project_matches m ON m.id=e.match_id WHERE m.project_id=$1`, [project.id]);
  const submissionIds = submissions.map(row => row.id);
  const { rows: versions } = await client.query(`SELECT id,submission_id,version,checked,summary,demo_url,submitted_at,repository_url<>'' AS has_repository,
    CASE WHEN $2<>'paid' THEN repository_url END AS repository_url
    FROM project_submission_versions WHERE submission_id=ANY($1::uuid[]) ORDER BY submission_id,version DESC`, [submissionIds, project.project_type]);
  const versionIds = versions.map(row => row.id);
  const { rows: files } = await client.query(`SELECT ${fileFields} FROM project_evidence_files
    WHERE submission_version_id=ANY($1::uuid[]) AND mime_type<>'application/zip' ORDER BY original_name,id`, [versionIds]);
  const codeReviewsEnabled = await codeReviewAvailable(client);
  const codeReviews = codeReviewsEnabled ? await readCodeReviews(client, assignments.map(row => row.id)) : [];
  return { project, milestones, assignments, submissions, versions, progress, evaluations, files, codeReviews, codeReviewsEnabled };
}

async function persistSubmission(client, item, milestoneId, draft, summary) {
  const { rows: [existing] } = await client.query('SELECT * FROM phase_submissions WHERE match_id=$1 AND milestone_id=$2', [item.id, milestoneId]);
  const { rows: [submission] } = await client.query(`INSERT INTO phase_submissions(match_id,milestone_id,summary) VALUES($1,$2,$3)
    ON CONFLICT(match_id,milestone_id) DO UPDATE SET summary=EXCLUDED.summary,status='submitted',feedback='',updated_at=NOW() RETURNING id`,
  [item.id, milestoneId, summary]);
  if (existing) {
    await client.query(`INSERT INTO project_submission_versions(submission_id,version,checked,summary,submitted_at,legacy)
      VALUES($1,1,false,$2,$3,true) ON CONFLICT DO NOTHING`, [existing.id, existing.summary, existing.updated_at]);
  }
  const { rows: [version] } = await client.query(`INSERT INTO project_submission_versions(submission_id,version,checked,summary,demo_url,repository_url)
    SELECT $1,COALESCE(max(version),0)+1,$2,$3,$4,$5 FROM project_submission_versions WHERE submission_id=$1 RETURNING id,version,submitted_at`,
  [submission.id, draft.checked, summary, draft.demo_url, draft.repository_url]);
  await client.query(`UPDATE project_evidence_files SET submission_version_id=$3
    WHERE match_id=$1 AND milestone_id=$2 AND submission_version_id IS NULL`, [item.id, milestoneId, version.id]);
  await client.query('UPDATE project_phase_progress SET summary=$3,revision=revision+1 WHERE match_id=$1 AND milestone_id=$2', [item.id, milestoneId, summary]);
  await notifyProjectActivity(client,{user:item.company_user_id,company:item.company_user_id,key:'submission:'+version.id,
    message:'New submission for '+item.title+'.',href:'/company/projects/'+item.project_id+'/submissions'},['Admin','Evaluator']);
  return version;
}

export function createDeliveryRouter(pool,github) {
  const router = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10485760, files: 1, fields: 0 } });
  const uploadLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false });

  router.get('/:id', async (req, res) => res.json(await transaction(pool, client => loadWorkspace(client, req.params.id, req.user.id, github))));

  function respond(status) {
    return async (req, res) => {
      await transaction(pool, async client => {
        const item = await assignment(client, req.params.id, req.user.id, true);
        if (item.status === status) return;
        if (item.status !== 'invited' || item.project_status === 'closed') fail(409, 'This invitation is no longer open.');
        if (status === 'accepted' && req.user.verificationStatus !== 'verified') fail(403, 'Verify your developer account before accepting.');
        const { rowCount } = await client.query(`UPDATE project_matches SET status=$2,responded_at=NOW()
          WHERE id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp())`, [item.id, status]);
        if (!rowCount) fail(409, 'This invitation has expired.');
        await notifyProjectActivity(client,{user:item.company_user_id,company:item.company_user_id,key:'project-reply:'+item.id,
          message:'Invitation '+status+' for '+item.title+'.',href:'/company/projects/'+item.project_id+'/progress'},['Admin','Evaluator']);
      });
      res.json({ ok: true, status });
    };
  }
  router.post('/:id/accept', respond('accepted'));
  router.post('/:id/decline', respond('declined'));
  router.post('/:id/code-review', async (req, res) => {
    const review = await transaction(pool, async client => {
      const item = await assignment(client, req.params.id, req.user.id, true);
      return respondToCodeReview(client, item, req.body);
    });
    res.json({ review });
  });

  router.put('/:id/phases/:milestoneId', async (req, res) => {
    const data = validate(progressSchema, req.body);
    const progress = await transaction(pool, async client => {
      const { item, milestoneId, draft } = await writablePhase(client, req);
      if (data.revision !== draft.revision) fail(409, 'This milestone changed. Reload it before saving.');
      const { rows: [progress] } = await client.query(`UPDATE project_phase_progress SET revision=revision+1,checked=$3,
        summary=$4,demo_url=$5,repository_url=$6,updated_at=NOW() WHERE match_id=$1 AND milestone_id=$2 RETURNING *`,
      [item.id, milestoneId, data.checked, data.summary, data.demoUrl, data.repositoryUrl]);
      return progress;
    });
    res.json({ progress });
  });

  router.post('/:id/phases/:milestoneId', async (req, res) => {
    const data = validate(submitSchema, req.body);
    const version = await transaction(pool, async client => {
      const { item, milestoneId, draft } = await writablePhase(client, req);
      const legacySummary = draft.revision === 0 && data.revision === undefined && data.summary;
      if (data.revision !== draft.revision && !legacySummary) fail(409, 'Reload the milestone before submitting.');
      const summary = draft.revision === 0 ? data.summary ?? draft.summary : draft.summary;
      if (summary.length < 5) fail(400, 'Save a submission summary before submitting.');
      if (!isGitHubRepository(draft.repository_url)) fail(400, 'Add an HTTPS GitHub repository, commit, or pull request link before submitting.');
      return persistSubmission(client,item,milestoneId,draft,summary);
    });
    res.json({ ok: true, version });
  });

  const publishUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:sourceZipLimit,files:1,fields:1,fieldSize:24000}}).single('file');
  router.post('/:id/phases/:milestoneId/github-invite',uploadLimit,async(req,res)=>{
    const {id,milestoneId}=req.params;
    if (!validId(milestoneId)) fail(404,'Milestone not found.');
    const item=await assignment(pool,id,req.user.id);
    if (!deliveryStatuses.includes(item.status)) fail(409,'This assignment cannot share milestone source.');
    if (!await milestoneCollaborationAvailable(pool,github)) fail(503,'GitHub milestone invitations are unavailable.');
    const initial=await milestoneShareTarget(pool,item,milestoneId);
    const connection=item.project_type==='paid' ? await reservePaidMilestoneShare(pool,github,req.user,initial) : null;
    const result=await transaction(pool,async client=>{
      const current=await assignment(client,id,req.user.id,true);
      if (!deliveryStatuses.includes(current.status) || current.project_type!==item.project_type) {
        fail(409,'This assignment changed. Reload before sharing milestone source.');
      }
      await client.query('SELECT owner_id FROM github_connections WHERE owner_id IN ($1,$2) ORDER BY owner_id FOR SHARE',
        [req.user.id,current.company_user_id]);
      const target=await milestoneShareTarget(client,current,milestoneId);
      return inviteMilestoneCollaborator(client,github,req.user,current,target,initial,connection);
    });
    res.json(result);
  });

  router.post('/:id/phases/:milestoneId/publish',uploadLimit,publishUpload,async(req,res)=>{
    let payload;
    try { payload=JSON.parse(req.body?.payload); }
    catch { fail(400,'Enter the milestone details before publishing.'); }
    const data=validate(progressSchema.omit({repositoryUrl:true}).extend({summary:z.string().trim().min(5).max(10000)}),payload);
    const {item}=await transaction(pool,async client=>{
      const phase=await writablePhase(client,req);
      if(phase.draft.revision!==data.revision) fail(409,'This milestone changed. Reload it before publishing.');
      return phase;
    });
    if(!req.file||!req.file.originalname.toLowerCase().endsWith('.zip')) fail(400,'Choose a source ZIP to publish.');
    const files=await readSourceZip(req.file.buffer);
    const connection=await reservePublication(pool,github,req.user,'milestone',item.id,item.title);
    const result=await transaction(pool,async client=>{
      const phase=await writablePhase(client,req);
      if(phase.draft.revision!==data.revision) fail(409,'This milestone changed. Reload it before publishing.');
      const published=await publishSource(client,github,req.user,'milestone',item.id,connection,files,'WeConnect milestone delivery');
      await client.query(`UPDATE project_phase_progress SET checked=$3,summary=$4,demo_url=$5,repository_url=$6,updated_at=NOW()
        WHERE match_id=$1 AND milestone_id=$2`,[item.id,phase.milestoneId,data.checked,data.summary,data.demoUrl,published.url]);
      const draft={checked:data.checked,demo_url:data.demoUrl,repository_url:published.url};
      const version=await persistSubmission(client,phase.item,phase.milestoneId,draft,data.summary);
      if(item.project_type==='paid') {
        await client.query(`INSERT INTO project_evidence_files(match_id,milestone_id,submission_version_id,original_name,mime_type,byte_size,content)
          VALUES($1,$2,$3,'weconnect-source.zip','application/zip',$4,$5)`,
        [item.id,phase.milestoneId,version.id,req.file.size,req.file.buffer]);
      }
      return {version,commitUrl:published.url};
    });
    res.json({ok:true,...result});
  });

  router.post('/:id/phases/:milestoneId/files', uploadLimit, upload.single('file'), async (req, res) => {
    const file = req.file;
    const zip = file?.size >= 22 && file.buffer.readUInt32LE(0) === 0x04034b50 && /\.zip$/i.test(file.originalname)
      && ['application/zip','application/x-zip-compressed','application/octet-stream'].includes(file.mimetype);
    const mime = zip ? 'application/zip' : file?.size ? detectType(file.buffer) : null;
    if (!mime || (!zip && mime !== file.mimetype)) fail(400,'Choose a valid PDF, PNG, JPEG, or source ZIP file.');
    const saved = await transaction(pool, async client => {
      const { item, milestoneId } = await writablePhase(client, req);
      if (zip && item.project_type !== 'paid') fail(400,'Private source ZIPs are available for paid projects.');
      const { rows: [quota] } = await client.query(`SELECT count(*)::int AS files,COALESCE(sum(byte_size),0)::int AS bytes
        FROM project_evidence_files WHERE match_id=$1 AND milestone_id=$2`, [item.id, milestoneId]);
      if (quota.files >= 20 || quota.bytes + file.size > 52428800) fail(400, 'The milestone evidence limit is 20 files and 50 MB, including submitted versions.');
      const name = file.originalname.replace(/[\\/\x00-\x1f]/g, '_').slice(-180) || 'evidence';
      const { rows: [saved] } = await client.query(`INSERT INTO project_evidence_files(match_id,milestone_id,original_name,mime_type,byte_size,content)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING ${fileFields}`, [item.id, milestoneId, name, mime, file.size, file.buffer]);
      return saved;
    });
    res.status(201).json({ file: saved });
  });

  router.get('/:id/files/:fileId', async (req, res) => {
    const item = await assignment(pool, req.params.id, req.user.id);
    await sendProjectFile(pool, res, req.params.fileId, 'f.match_id=$2', item.id);
  });

  router.delete('/:id/phases/:milestoneId/files/:fileId', async (req, res) => {
    if (!validId(req.params.fileId)) fail(404, 'File not found.');
    await transaction(pool, async client => {
      const { item, milestoneId } = await writablePhase(client, req);
      const { rowCount } = await client.query(`DELETE FROM project_evidence_files WHERE id=$1 AND match_id=$2 AND milestone_id=$3
        AND submission_version_id IS NULL`, [req.params.fileId, item.id, milestoneId]);
      if (!rowCount) fail(404, 'Draft file not found.');
    });
    res.status(204).end();
  });
  return router;
}

async function sendProjectFile(client, res, fileId, scope, ownerId, { inline = false } = {}) {
  if (!validId(fileId)) fail(404, 'File not found.');
  const { rows: [file] } = await client.query(`SELECT f.original_name,f.mime_type,f.content FROM project_evidence_files f
    JOIN project_matches m ON m.id=f.match_id WHERE f.id=$1 AND ${scope}`, [fileId, ownerId]);
  if (!file) fail(404, 'File not found.');
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  if (inline) {
    res.type(file.mime_type).send(Buffer.from(file.content));
  } else {
    res.attachment(file.original_name).type(file.mime_type).send(Buffer.from(file.content));
  }
}

export async function sendCompanyProjectEvidence(client, res, projectId, fileId, options = {}) {
  await sendProjectFile(client, res, fileId,
    "m.project_id=$2 AND m.status IN ('accepted','selected','hired') AND f.submission_version_id IS NOT NULL AND f.mime_type<>'application/zip'", projectId, options);
}
