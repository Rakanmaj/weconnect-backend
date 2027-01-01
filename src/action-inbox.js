import { Router } from 'express';
import { authenticationRequired } from './auth.js';
import { codeReviewAvailable } from './project-code-review.js';
import { activePurchaseAlternative } from './project-purchase-options.js';
import { payoutReceiptJoin } from './payout-receipts.js';
//hi trying
const action = (key, section, label, href=section, assignmentId=null, relatedPath=null) =>
  ({key,section,label,href,assignmentId,relatedPath});

async function rows(db,sql,params=[]) {
  return (await db.query(sql,params)).rows;
}

async function notifications(db,user) {
  const items=await rows(db,`SELECT id,read_at FROM workflow_notifications
    WHERE user_id=$1 AND (company_id IS NULL OR company_id=$2) ORDER BY created_at DESC LIMIT 100`,
  [user.id,user.companyAccess?.companyId??null]);
  const section='/'+user.role+'/notifications';
  return items.filter(item=>!item.read_at).map(item=>action('notification:'+item.id,section,'Read notification',section+'#notification-'+item.id));
}

async function hiringActions(db,user) {
  const company=user.role==='company';
  if(company&&!user.companyAccess.permissions.includes('hiring:manage')) return [];
  const scope=company?'p.company_user_id':'c.developer_id';
  const owner=company?user.companyAccess.companyId:user.id;
  const candidateScope=`JOIN company_projects p ON p.id=c.project_id
    WHERE ${scope}=$1 AND c.status='shortlisted' AND p.status<>'closed'`;
  const interviewStatus=company?"i.status='reschedule-requested' OR (i.status='confirmed' AND i.begins_at<=NOW())":"i.status='requested'";
  const offerStatus=company?"o.status='accepted'":"o.status='sent' AND o.expires_at>NOW()";
  const [interviews,offers,readyToOffer]=await Promise.all([
    rows(db,`SELECT i.id,i.status,p.title FROM hiring_interviews i JOIN hiring_candidates c ON c.id=i.candidate_id
      ${candidateScope} AND (${interviewStatus})`,[owner]),
    rows(db,`SELECT o.id,c.id AS candidate_id,p.title FROM hiring_offers o JOIN hiring_candidates c ON c.id=o.candidate_id
      ${candidateScope} AND (${offerStatus})`,[owner]),
    company?rows(db,`SELECT c.id,p.title FROM hiring_candidates c ${candidateScope}
      AND EXISTS (SELECT 1 FROM hiring_interviews i WHERE i.candidate_id=c.id AND i.status='completed')
      AND NOT EXISTS (SELECT 1 FROM hiring_offers o WHERE o.candidate_id=c.id
        AND (o.status='accepted' OR (o.status='sent' AND o.expires_at>NOW())))`,[owner]):[],
  ]);
  const interviewSection=company?'/company/interviews':'/developer/career';
  const offerSection=company?'/company/offers':'/developer/career';
  return [
    ...interviews.map(item=>action('interview:'+item.id,interviewSection,
      (company?(item.status==='confirmed'?'Complete interview':'Reschedule interview'):'Reply to interview')+' · '+item.title,
      interviewSection+'#interview-'+item.id)),
    ...offers.map(item=>action('offer:'+item.id,offerSection,(company?'Record hire':'Reply to offer')+' · '+item.title,
      (company?offerSection+'?candidate='+item.candidate_id:offerSection)+'#offer-'+item.id)),
    ...readyToOffer.map(item=>action('offer-ready:'+item.id,offerSection,'Send an offer · '+item.title,
      offerSection+'?candidate='+item.id+'#offer-form-'+item.id)),
  ];
}

async function financeActions(db,user) {
  if(user.role==='company') {
    if(!user.companyAccess.permissions.includes('finance:view')||user.verificationStatus!=='verified') return [];
    const items=await rows(db,`SELECT DISTINCT ON (p.id) p.id,m.id AS match_id,p.title
      FROM project_evaluations e JOIN project_matches m ON m.id=e.match_id
      JOIN company_projects p ON p.id=m.project_id JOIN project_briefs b ON b.project_id=p.id
      WHERE p.company_user_id=$1 AND p.project_type='paid' AND b.budget>0 AND e.outcome='completed'
        AND NOT EXISTS (SELECT 1 FROM manual_purchases i WHERE i.project_id=p.id AND i.status<>'reversed')
        AND NOT EXISTS (${activePurchaseAlternative('p.id')})
        AND EXISTS (SELECT 1 FROM project_submission_versions v JOIN phase_submissions s ON s.id=v.submission_id
          WHERE s.match_id=m.id AND v.id::text IN (SELECT evidence->>'version_id' FROM jsonb_array_elements(e.submission_evidence) evidence)
          AND (v.repository_url<>'' OR EXISTS (SELECT 1 FROM project_evidence_files f WHERE f.submission_version_id=v.id
            AND f.match_id=m.id AND f.mime_type='application/zip')))
      ORDER BY p.id,e.published_at DESC,e.match_id`,[user.companyAccess.companyId]);
    return items.map(item=>action('paid-decision:'+item.id,'/company/payments','Decide on a completed submission · '+item.title,
      '/company/payments?assignment='+item.match_id,item.match_id,'/company/projects/'+item.id+'/decision'));
  }
  const admin=user.role==='admin';
  const conditions=admin?"i.status='invoiced' OR (i.status='confirmed' AND i.paid_at IS NULL AND receipt.developer_received_at IS NOT NULL)"
    :"m.developer_id=$1 AND i.status='confirmed' AND i.paid_at IS NULL AND receipt.developer_received_at IS NULL";
  const items=await rows(db,`SELECT i.id,i.status,p.title FROM manual_purchases i
    JOIN project_matches m ON m.id=i.match_id JOIN company_projects p ON p.id=i.project_id
    ${payoutReceiptJoin} WHERE ${conditions}`,admin?[]:[user.id]);
  const section=admin?'/admin/payments':'/developer/earnings';
  return items.map(item=>action('payout:'+item.id,section,
    (admin?(item.status==='invoiced'?'Confirm company payment':'Confirm developer payout'):'Acknowledge payout receipt')+' · '+item.title,
    section+'#payout-'+item.id));
}

async function projectActions(db,user) {
  const company=user.role==='company';
  if(company&&!user.companyAccess.permissions.includes('evaluations:manage')) return [];
  const owner=company?user.companyAccess.companyId:user.id;
  const scope=company?'p.company_user_id':'m.developer_id';
  const withReviews=await codeReviewAvailable(db);
  const joins=`FROM project_matches m JOIN company_projects p ON p.id=m.project_id
    ${withReviews?'LEFT JOIN project_code_reviews r ON r.match_id=m.id':''}`;
  const deliveryReady=`WHERE ${scope}=$1 AND m.status IN ('accepted','selected'${company?",'hired'":''}) AND p.status<>'closed'
    AND NOT EXISTS (SELECT 1 FROM project_evaluations e WHERE e.match_id=m.id)`;
  const [phases,meetings,invitations] = await Promise.all([
    rows(db,`SELECT m.id AS match_id,p.id AS project_id,p.title,phase.id,phase.title AS phase,s.status ${joins}
      JOIN project_milestones phase ON phase.project_id=p.id
      LEFT JOIN phase_submissions s ON s.milestone_id=phase.id AND s.match_id=m.id
      ${deliveryReady} AND ${company?"s.status='submitted'":"(s.id IS NULL OR s.status='revision')"}`,[owner]),
    company?rows(db,`SELECT m.id AS match_id,p.id AS project_id,p.title,
      ${withReviews?'r.status':'NULL::text'} AS review_status ${joins} ${deliveryReady}
      AND EXISTS (SELECT 1 FROM project_milestones phase WHERE phase.project_id=p.id)
      AND NOT EXISTS (SELECT 1 FROM project_milestones phase LEFT JOIN phase_submissions s
        ON s.milestone_id=phase.id AND s.match_id=m.id WHERE phase.project_id=p.id
        AND (s.id IS NULL OR s.status NOT IN ('submitted','accepted')))
      ${withReviews?"AND (r.status IS NULL OR r.status IN ('completed','reschedule-requested','superseded') OR (r.status IN ('confirmed','requested') AND r.begins_at<=NOW()))":''}`,[owner])
      :withReviews?rows(db,`SELECT m.id AS match_id,p.id AS project_id,p.title
        ${joins} ${deliveryReady} AND r.status='requested'`,[owner]):[],
    !company?rows(db,`SELECT m.id,p.title ${joins} WHERE m.developer_id=$1 AND m.status='invited'
       AND (m.expires_at IS NULL OR m.expires_at>NOW()) AND p.status<>'closed'`,[owner]):[],
  ]);
  const section=company?'/company/evaluations':'/developer/projects';
  const projectPath=item=>company?'/company/projects/'+item.project_id+'/evaluation':section+'/'+item.match_id;
  const target=item=>projectPath(item)+(company?'?assignment='+item.match_id:'');
  return [
    ...phases.map(item=>action('milestone:'+item.match_id+':'+item.id,section,
      (company?'Review milestone':item.status==='revision'?'Revise milestone':'Submit milestone')+' · '+item.phase,
      target(item)+'#milestone-'+item.id,item.match_id,projectPath(item))),
    ...meetings.map(item=>{
      const evaluation=company && (!withReviews||item.review_status==='completed');
      const reviewLabel=company?(item.review_status==='confirmed'?'Complete code review':
        ['reschedule-requested','requested'].includes(item.review_status)?'Propose a new code-review time':'Request final code review'):'Reply to final code review';
      const key=(evaluation?'evaluation:':'code-review:')+item.match_id;
      return action(key,section,(evaluation?'Publish final evaluation':reviewLabel)+' · '+item.title,
        target(item)+'#'+(evaluation?'final-evaluation':'code-review'),item.match_id,projectPath(item));
    }),
    ...invitations.map(item=>action('invitation:'+item.id,section,'Respond to invitation · '+item.title,section+'/invitations/'+item.id,item.id)),
  ];
}

async function adminActions(db) {
  const [accounts,reviews,disputes]=await Promise.all([
    rows(db,`SELECT u.id,u.role,concat_ws(' ',u.first_name,u.last_name) AS name FROM account_verifications v
      JOIN users u ON u.id=v.user_id WHERE v.status='pending' AND u.role IN ('developer','company')`),
    rows(db,`SELECT a.id,v.title FROM growth_attempts a JOIN growth_activity_versions v ON v.activity_id=a.activity_id
      AND v.version=a.version WHERE a.status='pending-review'`),
    rows(db,`SELECT d.id,p.title FROM project_disputes d JOIN project_matches m ON m.id=d.match_id
      JOIN company_projects p ON p.id=m.project_id WHERE d.status='open'`),
  ]);
  return [
    ...accounts.map(item=>{
      const section='/admin/'+item.role+'-verification';
      return action('verification:'+item.id,section,'Review account · '+item.name,section+'/'+item.id);
    }),
    ...reviews.map(item=>action('growth-review:'+item.id,'/admin/growth-reviews','Review submission · '+item.title,'/admin/growth-reviews/'+item.id)),
    ...disputes.map(item=>action('dispute:'+item.id,'/admin/disputes','Resolve dispute · '+item.title,'/admin/disputes#dispute-'+item.id)),
  ];
}

async function personalActions(db,user) {
  const section='/'+user.role+'/verification';
  if(user.role==='company'&&!user.companyAccess.permissions.includes('company:manage')) return [];
  const owner=user.companyAccess?.companyId??user.id;
  const [verification,followups]=await Promise.all([
    rows(db,"SELECT user_id FROM account_verifications WHERE user_id=$1 AND status='more-info'",[owner]),
    user.role==='developer'?rows(db,`SELECT a.id,v.title FROM growth_attempts a JOIN growth_activity_versions v ON v.activity_id=a.activity_id AND v.version=a.version
      WHERE a.user_id=$1 AND a.status='active' AND to_jsonb(a)->'assessment_followup'->>'state' IN ('answering','submitted')`,[user.id]):[],
  ]);
  return [
    ...verification.map(()=>action('verification-info',section,'Update verification details')),
    ...followups.map(item=>action('follow-up:'+item.id,'/developer/assessment','Finish adaptive follow-up · '+item.title,
      '/developer/assessment?attempt='+item.id)),
  ];
}

export function createActionInbox(pool) {
  const router=Router();
  router.use(authenticationRequired(pool));
  router.get('/',async(req,res)=>{
    const user=req.user;
    const [ready]=await rows(pool,"SELECT to_regclass('public.manual_purchases') IS NOT NULL AS available");
    if(!ready.available) return res.json({items:[]});
    const sections=await Promise.all([
      notifications(pool,user),
      financeActions(pool,user),
      ...(user.role==='admin'?[adminActions(pool)]:[hiringActions(pool,user),projectActions(pool,user),personalActions(pool,user)]),
    ]);
    res.json({items:sections.flat()});
  });
  return router;
}
