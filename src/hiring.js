import { Router } from 'express';
import { z } from 'zod';
import { authenticationRequired, roleRequired } from './auth.js';
import { requireCompanyPermission } from './company-access.js';
import { transaction } from './db.js';
import { fail, validate } from './errors.js';
import { FIRST_SALARY_FEE } from './marketplace.js';
import { audit, notify, notifyCompanyTeam, resourceId } from './workflow-data.js';
import { companyAiLimit, explainHiringRecommendations, loadHiringEvidence } from './ai/company-workflows.js';
import { activePurchaseAlternative, paidProjectHireEnabled, purchaseAlternativeFlag } from './project-purchase-options.js';

const timestamp=z.iso.datetime({offset:true});
const interviewForm=z.object({beginsAt:timestamp,meeting:z.string().trim().min(3).max(500)});
const offerForm=z.object({
  position:z.string().trim().min(2).max(150),salary:z.number().min(0.01).max(10000000).multipleOf(0.01),
  currency:z.enum(['JOD','USD','EUR']),expiresAt:timestamp,terms:z.string().trim().min(3).max(4000),
});
const candidateSql=`SELECT c.*,p.title,p.company_user_id,p.status AS project_status,cp.company_name,
  concat_ws(' ',u.first_name,u.last_name) AS developer_name
  FROM hiring_candidates c JOIN company_projects p ON p.id=c.project_id
  JOIN company_profiles cp ON cp.user_id=p.company_user_id JOIN users u ON u.id=c.developer_id`;

async function candidateFor(client,req) {
  const company=req.user.role==='company';
  const filter=company?'p.company_user_id':'c.developer_id';
  const actor=company?req.user.companyAccess.companyId:req.user.id;
  const keys=[resourceId(req.params.id),actor];
  const where=' WHERE c.id=$1 AND '+filter+'=$2';
  const {rowCount}=await client.query('SELECT p.id FROM hiring_candidates c JOIN company_projects p ON p.id=c.project_id'+where+' FOR UPDATE OF p',keys);
  if(!rowCount) fail(404,'Hiring candidate not found.');
  const {rows:[candidate]}=await client.query(candidateSql+where,keys);
  if(!candidate) fail(404,'Hiring candidate not found.');
  return candidate;
}

async function hiringList(pool,req) {
  const filter={company:'p.company_user_id',developer:'c.developer_id'}[req.user.role];
  const values=filter?[req.user.companyAccess?.companyId||req.user.id]:[];
  const {rows:candidates}=await pool.query(candidateSql+(filter?' WHERE '+filter+'=$1':'')+' ORDER BY c.created_at DESC,c.id LIMIT 200',values);
  const ids=candidates.map(row=>row.id);
  const {rows:interviews}=await pool.query('SELECT * FROM hiring_interviews WHERE candidate_id=ANY($1::uuid[]) ORDER BY created_at DESC,id',[ids]);
  const {rows:offers}=await pool.query(
    `SELECT id,candidate_id,position,salary,currency,expires_at,terms,created_at,decided_at,
     ${purchaseAlternativeFlag} AS replaces_project_purchase,
     CASE WHEN status='sent' AND expires_at<=NOW() THEN 'expired' ELSE status END AS status
     FROM hiring_offers o WHERE candidate_id=ANY($1::uuid[]) ORDER BY created_at DESC,id`,[ids]);
  return {candidates,interviews,offers};
}

function candidateNotice(client,candidate,key,message,toDeveloper) {
  const event={user:toDeveloper?candidate.developer_id:candidate.company_user_id,
    company:toDeveloper?null:candidate.company_user_id,key,message:message+' for '+candidate.title+'.',
    href:toDeveloper?'/developer/career':'/company/hiring'};
  return toDeveloper?notify(client,event):notifyCompanyTeam(client,event,['Admin','Recruiter']);
}

function requireOpen(candidate) {
  if(candidate.status!=='shortlisted'||candidate.project_status==='closed') fail(409,'This hiring case is closed.');
}
const requireFuture=(date,label)=>{
  if(Date.parse(date)<=Date.now()) fail(400,'Choose a future '+label+'.');
};

async function shortlistCandidate(client,match,actor) {
  const keys=[match.project_id,match.developer_id];
  const {rows:[created]}=await client.query(
    'INSERT INTO hiring_candidates(project_id,developer_id,created_by) VALUES($1,$2,$3) ON CONFLICT(project_id,developer_id) DO NOTHING RETURNING *',
    [...keys,actor]);
  if(created) {
    await audit(client,actor,'candidate.shortlisted',created.id);
    return created;
  }
  return (await client.query('SELECT * FROM hiring_candidates WHERE project_id=$1 AND developer_id=$2',keys)).rows[0];
}

async function sendOffer(client,candidate,data,actor,replacesPurchase=false) {
  await client.query("UPDATE hiring_offers SET status='expired',decided_at=NOW() WHERE candidate_id=$1 AND status='sent' AND expires_at<=NOW()",[candidate.id]);
  const open=await client.query("SELECT 1 FROM hiring_offers WHERE candidate_id=$1 AND status IN ('sent','accepted')",[candidate.id]);
  if(open.rowCount) fail(409,'The candidate has an active offer.');
  const flagColumn=replacesPurchase?',replaces_project_purchase':'';
  const flagValue=replacesPurchase?',TRUE':'';
  const {rows:[saved]}=await client.query(
    `INSERT INTO hiring_offers(candidate_id,position,salary,currency,expires_at,terms${flagColumn})
      VALUES($1,$2,$3,$4,$5,$6${flagValue}) RETURNING *`,
    [candidate.id,data.position,data.salary,data.currency,data.expiresAt,data.terms]);
  await audit(client,actor,'offer.sent',saved.id,{replacesProjectPurchase:replacesPurchase});
  await candidateNotice(client,candidate,'offer-sent:'+saved.id,replacesPurchase
    ?'Hiring offer instead of purchasing your submission':'New offer',true);
  return saved;
}

async function projectRecommendations(pool, req) {
  const project = resourceId(req.params.projectId);
  const company = req.user.companyAccess.companyId;
  const { rows: [requirements] } = await pool.query(
    `SELECT p.status, p.weekly_hours, coalesce(b.career_path, '') AS career_path,
       coalesce(b.skills, ARRAY[]::text[]) AS skills
     FROM company_projects p LEFT JOIN project_briefs b ON b.project_id=p.id
     WHERE p.id=$1 AND p.company_user_id=$2`, [project, company],
  );
  if (!requirements) fail(404, 'Project not found.');
  const { rows: items } = await pool.query(
    `SELECT m.id,m.developer_id,m.rank,m.total_score,m.reasons,d.career_path,d.weekly_hours,
       concat_ws(' ',u.first_name,u.last_name) AS developer_name,c.id AS candidate_id
     FROM project_matches m JOIN users u ON u.id=m.developer_id AND u.account_status='active'
     JOIN account_verifications v ON v.user_id=m.developer_id AND v.status='verified'
     JOIN developer_profiles d ON d.user_id=m.developer_id
     LEFT JOIN hiring_candidates c ON c.project_id=m.project_id AND c.developer_id=m.developer_id
     WHERE m.project_id=$1 AND m.status IN ('proposed','invited','accepted','selected')
       AND (m.status<>'invited' OR m.expires_at>NOW()) ORDER BY m.rank,m.id`, [project],
  );
  return { requirements, items };
}

export function createHiringRouter(pool,role,workflowAi = {}) {
  const router=Router();
  router.use(authenticationRequired(pool),roleRequired(role));
  if(role==='company') router.use(requireCompanyPermission('hiring:manage'));
  router.get('/',async(req,res)=>res.json(await hiringList(pool,req)));
  if(role==='admin') return router;
  if(role==='developer') {
    router.put('/:id/interviews/:interviewId',async(req,res)=>res.json({item:await changeInterview(pool,req)}));
    router.post('/:id/offers/:offerId/reply',async(req,res)=>{
      const {action}=validate(z.object({action:z.enum(['accepted','rejected'])}),req.body);
      res.json({item:await changeOffer(pool,req,action)});
    });
    return router;
  }

  router.get('/recommendations/:projectId',async(req,res)=>{
    const { items, requirements } = await projectRecommendations(pool, req);
    res.json({ items, requirements: {
      careerPath: requirements.career_path,
      skills: requirements.skills,
      weeklyHours: requirements.weekly_hours,
    } });
  });

  router.post('/recommendations/:projectId/explain', companyAiLimit(workflowAi.limit), async (req, res) => {
    if (req.user.verificationStatus !== 'verified') fail(403, 'Verify your company before generating hiring explanations.');
    const { requirements, items } = await projectRecommendations(pool, req);
    if (!['matched', 'active'].includes(requirements.status)) fail(409, 'Open an active project with matches.');
    const candidates = items.slice(0, 4);
    if (!candidates.length) return res.json({ source: 'evidence', items: [] });
    const evidence = await loadHiringEvidence(pool, candidates.map(row => row.developer_id), requirements.career_path);
    res.json(await explainHiringRecommendations(requirements, candidates, evidence, workflowAi.model));
  });

  router.post('/shortlist',async(req,res)=>{
    if(req.user.verificationStatus!=='verified') fail(403,'Verify your company before shortlisting.');
    const {matchId}=validate(z.object({matchId:z.uuid()}),req.body);
    const item=await transaction(pool,async client=>{
      const {rows:[match]}=await client.query(
        `SELECT m.project_id,m.developer_id FROM project_matches m JOIN company_projects p ON p.id=m.project_id
         JOIN account_verifications v ON v.user_id=m.developer_id AND v.status='verified'
         JOIN users u ON u.id=m.developer_id AND u.account_status='active'
         WHERE m.id=$1 AND p.company_user_id=$2 AND p.status IN ('matched','active')
         AND m.status IN ('proposed','invited','accepted','selected')
         AND (m.status<>'invited' OR m.expires_at>NOW()) FOR UPDATE OF p`,[matchId,req.user.companyAccess.companyId]);
      if(!match) fail(404,'Eligible match not found.');
      return shortlistCandidate(client,match,req.user.id);
    });
    res.status(201).json({item});
  });

  router.post('/paid-project-offers',requireCompanyPermission('finance:view'),async(req,res)=>{
    if(req.user.verificationStatus!=='verified') fail(403,'Verify your company before sending a hiring offer.');
    const data=validate(offerForm.extend({matchId:z.uuid()}),req.body);
    requireFuture(data.expiresAt,'offer expiry');
    const item=await transaction(pool,async client=>{
      if(!(await paidProjectHireEnabled(client))) fail(503,'Apply the database migration for paid project hiring.');
      const {rows:[match]}=await client.query(
        `SELECT p.id AS project_id,p.title,p.company_user_id,p.status AS project_status,m.developer_id
         FROM project_matches m JOIN company_projects p ON p.id=m.project_id
         JOIN project_briefs b ON b.project_id=p.id AND b.budget>0
         JOIN project_evaluations e ON e.match_id=m.id AND e.outcome='completed'
         JOIN account_verifications v ON v.user_id=m.developer_id AND v.status='verified'
         JOIN users u ON u.id=m.developer_id AND u.account_status='active'
         WHERE m.id=$1 AND p.company_user_id=$2 AND p.project_type='paid' AND p.status IN ('matched','active')
           AND m.status IN ('accepted','selected') FOR UPDATE OF p`,[data.matchId,req.user.companyAccess.companyId]);
      if(!match) fail(404,'Completed paid assignment not found.');
      const {rowCount:invoice}=await client.query("SELECT 1 FROM manual_purchases WHERE project_id=$1 AND status<>'reversed'",[match.project_id]);
      if(invoice) fail(409,'An invoice already exists for this project. Use the existing finance record or the regular hiring flow.');
      const {rowCount:active}=await client.query(activePurchaseAlternative('$1'),[match.project_id]);
      if(active) fail(409,'This project already has a hiring offer instead of a purchase.');
      const candidate=await shortlistCandidate(client,match,req.user.id);
      // The completed delivery evaluation is evidence for this specific offer.
      if(candidate.status==='rejected') {
        await client.query("UPDATE hiring_candidates SET status='shortlisted' WHERE id=$1",[candidate.id]);
        candidate.status='shortlisted';
        await audit(client,req.user.id,'candidate.reopened',candidate.id);
      }
      const open={...match,...candidate};
      requireOpen(open);
      return sendOffer(client,open,data,req.user.id,true);
    });
    res.status(201).json({item});
  });

  router.post('/:id/reject',async(req,res)=>{
    await transaction(pool,async client=>{
      const candidate=await candidateFor(client,req);
      requireOpen(candidate);
      const {rowCount}=await client.query("SELECT 1 FROM hiring_offers WHERE candidate_id=$1 AND status='accepted'",[candidate.id]);
      if(rowCount) fail(409,'The candidate accepted an offer.');
      await client.query("UPDATE hiring_candidates SET status='rejected' WHERE id=$1",[candidate.id]);
      await client.query("UPDATE hiring_interviews SET status='cancelled',version=version+1 WHERE candidate_id=$1 AND status IN ('requested','confirmed','reschedule-requested')",[candidate.id]);
      await client.query("UPDATE hiring_offers SET status=CASE WHEN expires_at<=NOW() THEN 'expired' ELSE 'withdrawn' END,decided_at=NOW() WHERE candidate_id=$1 AND status='sent'",[candidate.id]);
      await audit(client,req.user.id,'candidate.rejected',candidate.id);
      await candidateNotice(client,candidate,'candidate-rejected:'+candidate.id,'Hiring closed',true);
    });
    res.sendStatus(204);
  });

  router.post('/:id/interviews',async(req,res)=>{
    const data=validate(interviewForm,req.body);
    requireFuture(data.beginsAt,'interview time');
    const item=await transaction(pool,async client=>{
      const candidate=await candidateFor(client,req);
      requireOpen(candidate);
      const {rowCount}=await client.query(
        "SELECT 1 FROM hiring_interviews WHERE candidate_id=$1 AND status IN ('requested','confirmed','reschedule-requested')",[candidate.id]);
      if(rowCount) fail(409,'Reschedule or close the current interview first.');
      const {rows:[saved]}=await client.query('INSERT INTO hiring_interviews(candidate_id,begins_at,meeting) VALUES($1,$2,$3) RETURNING *',
        [candidate.id,data.beginsAt,data.meeting]);
      await audit(client,req.user.id,'interview.requested',saved.id);
      await candidateNotice(client,candidate,'interview:'+saved.id+':1','New interview',true);
      return saved;
    });
    res.status(201).json({item});
  });
  router.put('/:id/interviews/:interviewId',async(req,res)=>res.json({item:await changeInterview(pool,req)}));

  router.post('/:id/offers',async(req,res)=>{
    const data=validate(offerForm,req.body);
    requireFuture(data.expiresAt,'offer expiry');
    const item=await transaction(pool,async client=>{
      const candidate=await candidateFor(client,req);
      requireOpen(candidate);
      const done=await client.query("SELECT 1 FROM hiring_interviews WHERE candidate_id=$1 AND status='completed'",[candidate.id]);
      if(!done.rowCount) fail(409,'Complete an interview before sending an offer.');
      return sendOffer(client,candidate,data,req.user.id);
    });
    res.status(201).json({item});
  });

  router.post('/:id/offers/:offerId/withdraw',async(req,res)=>res.json({item:await changeOffer(pool,req,'withdrawn')}));
  router.post('/:id/hire',async(req,res)=>{
    const {offerId}=validate(z.object({offerId:z.uuid()}),req.body);
    const item=await transaction(pool,async client=>{
      const candidate=await candidateFor(client,req);
      const {rows:[offer]}=await client.query("SELECT * FROM hiring_offers WHERE id=$1 AND candidate_id=$2 AND status='accepted'",[offerId,candidate.id]);
      if(!offer) fail(409,'An accepted offer is required.');
      if(candidate.status==='hired') return candidate;
      requireOpen(candidate);
      const {rowCount}=await client.query("SELECT 1 FROM users WHERE id=$1 AND account_status='active' FOR UPDATE",[candidate.developer_id]);
      if(!rowCount) fail(409,'This developer account is unavailable.');
      await client.query(
        `INSERT INTO project_hires(project_id,developer_id,salary,fee_percent,fee_amount)
         VALUES($1,$2,$3,$4,ROUND($3::numeric*$4::numeric/100,2)) ON CONFLICT(project_id,developer_id) DO NOTHING`,
        [candidate.project_id,candidate.developer_id,offer.salary,FIRST_SALARY_FEE]);
      await client.query("UPDATE project_matches SET status='hired' WHERE project_id=$1 AND developer_id=$2",[candidate.project_id,candidate.developer_id]);
      const {rows:[saved]}=await client.query("UPDATE hiring_candidates SET status='hired' WHERE id=$1 RETURNING *",[candidate.id]);
      await audit(client,req.user.id,'candidate.hired',candidate.id,{offerId});
      await candidateNotice(client,candidate,'candidate-hired:'+candidate.id,'Hiring confirmed',true);
      return saved;
    });
    res.json({item});
  });
  return router;
}

async function changeInterview(pool,req) {
  const company=req.user.role==='company';
  const version=z.number().int().positive();
  const data=company?validate(z.discriminatedUnion('action',[
    interviewForm.extend({action:z.literal('reschedule'),version}),
    z.object({action:z.enum(['cancel','complete']),version}),
  ]),req.body):validate(z.object({action:z.enum(['confirm','decline','requestReschedule']),version,reply:z.string().trim().max(1000).default('')}),req.body);
  return transaction(pool,async client=>{
    const candidate=await candidateFor(client,req);
    requireOpen(candidate);
    const {rows:[current]}=await client.query('SELECT * FROM hiring_interviews WHERE id=$1 AND candidate_id=$2 FOR UPDATE',
      [resourceId(req.params.interviewId),candidate.id]);
    if(!current) fail(404,'Interview not found.');
    if(current.version!==data.version) fail(409,'The interview changed. Reload before responding.');
    const open=['requested','confirmed','reschedule-requested'];
    const transitions={reschedule:open,cancel:open,complete:['confirmed'],confirm:['requested'],
      decline:['requested','confirmed'],requestReschedule:['requested','confirmed']};
    if(!transitions[data.action].includes(current.status)) fail(409,'This interview action is unavailable.');
    if(data.action==='reschedule') requireFuture(data.beginsAt,'interview time');
    if(data.action==='confirm'&&new Date(current.begins_at)<=new Date()) fail(409,'Ask the company for a new time.');
    if(data.action==='complete'&&new Date(current.begins_at)>new Date()) fail(409,'This interview has not started yet.');
    const status={reschedule:'requested',cancel:'cancelled',complete:'completed',confirm:'confirmed',decline:'declined',requestReschedule:'reschedule-requested'}[data.action];
    const {rows:[item]}=await client.query(
      'UPDATE hiring_interviews SET status=$2,begins_at=COALESCE($3,begins_at),meeting=COALESCE($4,meeting),reply=$5,version=version+1 WHERE id=$1 RETURNING *',
      [current.id,status,data.beginsAt??null,data.meeting??null,data.reply??'']);
    await audit(client,req.user.id,'interview.'+status,item.id,{version:item.version});
    await candidateNotice(client,candidate,'interview:'+item.id+':'+item.version,'Interview '+status.replaceAll('-',' '),company);
    return item;
  });
}

async function changeOffer(pool,req,status) {
  return transaction(pool,async client=>{
    const candidate=await candidateFor(client,req);
    requireOpen(candidate);
    const {rows:[item]}=await client.query(
      "UPDATE hiring_offers SET status=$3,decided_at=NOW() WHERE id=$1 AND candidate_id=$2 AND status='sent' AND expires_at>NOW() RETURNING *",
      [resourceId(req.params.offerId),candidate.id,status]);
    if(!item) fail(409,'This offer is no longer open.');
    await audit(client,req.user.id,'offer.'+status,item.id);
    await candidateNotice(client,candidate,'offer-'+status+':'+item.id,'Offer '+status,req.user.role==='company');
    return item;
  });
}
