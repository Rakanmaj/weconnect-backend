import { Router } from 'express';
import { z } from 'zod';
import { authenticationRequired,roleRequired } from './auth.js';
import { requireCompanyPermission } from './company-access.js';
import { transaction } from './db.js';
import { fail,validate } from './errors.js';
import { readSettings } from './platform-settings.js';
import { audit,csv,notify,resourceId } from './workflow-data.js';

const selectPurchases=`SELECT i.*,p.title,p.company_user_id,cp.company_name,m.developer_id,
  concat_ws(' ',u.first_name,u.last_name) AS developer_name
  FROM manual_purchases i JOIN company_projects p ON p.id=i.project_id
  JOIN company_profiles cp ON cp.user_id=p.company_user_id
  JOIN project_matches m ON m.id=i.match_id JOIN users u ON u.id=m.developer_id`;
const financeFields=['id','title','company_name','developer_name','status','currency','gross','commission_percent',
  'commission','payout','receipt_reference','confirmed_at','payout_reference','paid_at','created_at'];

async function listPurchases(pool,req,limit=150) {
  const filter={company:'p.company_user_id',developer:'m.developer_id'}[req.user.role];
  const values=filter?[req.user.companyAccess?.companyId||req.user.id,limit]:[limit];
  const where=filter?' WHERE '+filter+'=$1':'';
  return (await pool.query(selectPurchases+where+' ORDER BY i.created_at DESC,i.id LIMIT $'+values.length,values)).rows;
}

async function createInvoice(pool,req) {
  const data=validate(z.object({matchId:z.uuid(),currency:z.enum(['JOD','USD','EUR'])}),req.body);
  const company=req.user.companyAccess?.companyId??null;
  return transaction(pool,async client=>{
    const {rows:[assignment]}=await client.query(
      `SELECT p.id AS project_id,p.title,p.company_user_id,b.budget,e.submission_evidence
       FROM project_matches m JOIN company_projects p ON p.id=m.project_id
       JOIN project_briefs b ON b.project_id=p.id
       JOIN project_evaluations e ON e.match_id=m.id AND e.outcome='completed'
       WHERE m.id=$1 AND p.project_type='paid' AND b.budget>0
        AND ($2::uuid IS NULL OR p.company_user_id=$2) FOR UPDATE OF p`,[data.matchId,company]);
    if(!assignment) fail(404,'Completed paid assignment not found.');
    const {rows:[current]}=await client.query("SELECT * FROM manual_purchases WHERE project_id=$1 AND status<>'reversed'",[assignment.project_id]);
    if(current) {
      if(current.match_id===data.matchId&&current.currency===data.currency) return current;
      fail(409,'Reverse the existing invoice before selecting a different purchase.');
    }
    const versions=assignment.submission_evidence.map(row=>row.version_id).filter(Boolean);
    const {rows:[source]}=await client.query(
      `SELECT COUNT(*)::int AS count FROM project_submission_versions v JOIN phase_submissions s ON s.id=v.submission_id
        WHERE v.id=ANY($1::uuid[]) AND s.match_id=$2 AND (v.repository_url<>'' OR EXISTS (
          SELECT 1 FROM project_evidence_files f WHERE f.submission_version_id=v.id AND f.match_id=$2 AND f.mime_type='application/zip'))`,[versions,data.matchId]);
    if(!source.count) fail(409,'The evaluated submission does not contain source. Ask the developer to submit a repository URL or source ZIP before final evaluation.');
    const {commissionPercent}=await readSettings(client);
    const {rows:[item]}=await client.query(
      `INSERT INTO manual_purchases(project_id,match_id,submission_ids,currency,gross,commission_percent,commission,payout)
       VALUES($1,$2,$3,$4,$5,$6,ROUND($5::numeric*$6::numeric/100,2),$5::numeric-ROUND($5::numeric*$6::numeric/100,2)) RETURNING *`,
      [assignment.project_id,data.matchId,versions,data.currency,assignment.budget,commissionPercent]);
    await audit(client,req.user.id,'invoice.created',item.id,{matchId:data.matchId});
    return item;
  });
}

async function financeAction(pool,req) {
  const data=validate(z.object({
    action:z.enum(['confirm','payout','reverse']),reference:z.string().trim().min(3).max(120),
  }),req.body);
  return transaction(pool,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(16021)');
    const {rows:[record]}=await client.query(selectPurchases+' WHERE i.id=$1 FOR UPDATE OF i,p',[resourceId(req.params.id)]);
    if(!record) fail(404,'Invoice not found.');
    if(data.action==='confirm'&&record.status==='confirmed'&&record.receipt_reference===data.reference) return record;
    if(data.action==='payout'&&record.status==='confirmed'&&record.payout_reference===data.reference) return record;
    if(data.action==='reverse'&&record.status==='reversed') return record;
    if((data.action==='confirm'&&record.status!=='invoiced')||
      (data.action==='payout'&&(record.status!=='confirmed'||record.paid_at))) fail(409,'This finance action is unavailable.');
    let change;
    if(data.action==='reverse') {
      change=await client.query("UPDATE manual_purchases SET status='reversed' WHERE id=$1 RETURNING *",[record.id]);
    } else {
      const field=data.action==='confirm'?'receipt_reference':'payout_reference';
      const {rowCount}=await client.query('SELECT 1 FROM manual_purchases WHERE '+field+'=$1',[data.reference]);
      if(rowCount) fail(409,'Reference already used.');
      const update=data.action==='confirm'?"status='confirmed',receipt_reference=$2,confirmed_at=NOW()":"payout_reference=$2,paid_at=NOW()";
      change=await client.query('UPDATE manual_purchases SET '+update+' WHERE id=$1 RETURNING *',[record.id,data.reference]);
    }
    await audit(client,req.user.id,'purchase.'+data.action,record.id,{reference:data.reference});
    const message={confirm:'Manual purchase confirmed',payout:'Manual payout recorded',reverse:'Manual purchase reversed'}[data.action]+' for '+record.title+'.';
    await notify(client,{user:record.developer_id,key:'purchase:'+record.id+':'+data.action,message,href:'/developer/earnings'});
    await notify(client,{user:record.company_user_id,company:record.company_user_id,key:'purchase:'+record.id+':'+data.action,message,href:'/company/payments'});
    return change.rows[0];
  });
}

export function createFinanceRouter(pool,role) {
  const router=Router();
  router.use(authenticationRequired(pool),roleRequired(role));
  if(role==='company') router.use(requireCompanyPermission('finance:view'));
  router.get('/',async(req,res)=>{
    const purchases=await listPurchases(pool,req);
    if(role==='developer') {
      const items=purchases.filter(row=>row.status!=='invoiced').map(({id,title,company_name,status,currency,payout,paid_at,created_at})=>
        ({id,title,company_name,status,currency,payout,paid_at,created_at}));
      return res.json({items});
    }
    const company=req.user.companyAccess?.companyId;
    const {rows:subscriptions}=company? await pool.query('SELECT * FROM manual_subscriptions WHERE company_id=$1',[company]):
      await pool.query(`SELECT s.*,c.company_name FROM manual_subscriptions s JOIN company_profiles c ON c.user_id=s.company_id
        ORDER BY s.updated_at DESC LIMIT 200`);
    const {rows:eligible}=await pool.query(
      `SELECT m.id AS match_id,p.title,b.budget,concat_ws(' ',u.first_name,u.last_name) AS developer_name
       FROM project_evaluations e JOIN project_matches m ON m.id=e.match_id JOIN company_projects p ON p.id=m.project_id
       JOIN project_briefs b ON b.project_id=p.id JOIN users u ON u.id=m.developer_id
       WHERE e.outcome='completed' AND p.project_type='paid' AND b.budget>0
        AND ($1::uuid IS NULL OR p.company_user_id=$1) ORDER BY e.published_at DESC LIMIT 200`,[company??null]);
    res.json({items:purchases,subscriptions,eligible});
  });
  if(role==='developer') return router;
  router.get('/export.csv',async(req,res)=>csv(res,'weconnect-finance.csv',await listPurchases(pool,req,5000),financeFields));
  router.post('/invoices',async(req,res)=>{
    if(role==='company'&&req.user.verificationStatus!=='verified') fail(403,'Verify your company before requesting an invoice.');
    res.status(201).json({item:await createInvoice(pool,req)});
  });
  if(role==='company') {
    router.get('/:id/source',async(req,res)=>{
      const {rows}=await pool.query(
        `SELECT phase.title,v.repository_url FROM manual_purchases i JOIN company_projects p ON p.id=i.project_id
         JOIN project_submission_versions v ON v.id=ANY(i.submission_ids)
         JOIN phase_submissions s ON s.id=v.submission_id AND s.match_id=i.match_id
         JOIN project_milestones phase ON phase.id=s.milestone_id AND phase.project_id=p.id
         WHERE i.id=$1 AND p.company_user_id=$2 AND i.status='confirmed' AND p.project_type='paid'
           AND v.repository_url<>'' ORDER BY phase.position`,[resourceId(req.params.id),req.user.companyAccess.companyId]);
      const {rows:archives}=await pool.query(
        `SELECT f.id,f.original_name,phase.title FROM manual_purchases i JOIN company_projects p ON p.id=i.project_id
         JOIN project_evidence_files f ON f.submission_version_id=ANY(i.submission_ids) AND f.match_id=i.match_id
         JOIN project_milestones phase ON phase.id=f.milestone_id AND phase.project_id=p.id
         WHERE i.id=$1 AND p.company_user_id=$2 AND i.status='confirmed' AND p.project_type='paid'
           AND f.mime_type='application/zip' ORDER BY phase.position,f.original_name`,[req.params.id,req.user.companyAccess.companyId]);
      if(!rows.length&&!archives.length) fail(404,'Purchased source not found.');
      res.json({items:rows,archives});
    });
    router.get('/:id/source/:fileId',async(req,res)=>{
      const {rows:[file]}=await pool.query(
        `SELECT f.original_name,f.content FROM manual_purchases i JOIN company_projects p ON p.id=i.project_id
         JOIN project_evidence_files f ON f.submission_version_id=ANY(i.submission_ids) AND f.match_id=i.match_id
         JOIN project_milestones phase ON phase.id=f.milestone_id AND phase.project_id=p.id
         WHERE i.id=$1 AND p.company_user_id=$2 AND i.status='confirmed' AND p.project_type='paid'
           AND f.id=$3 AND f.mime_type='application/zip'`,[resourceId(req.params.id),req.user.companyAccess.companyId,resourceId(req.params.fileId)]);
      if(!file) fail(404,'Purchased archive not found.');
      res.set('Content-Security-Policy',"default-src 'none'; sandbox");
      res.attachment(file.original_name).type('application/zip').send(Buffer.from(file.content));
    });
    return router;
  }
  router.post('/:id/action',async(req,res)=>res.json({item:await financeAction(pool,req)}));
  router.put('/subscriptions/:companyId',async(req,res)=>{
    const data=validate(z.object({plan:z.enum(['starter','growth','enterprise']),status:z.enum(['trial','active','ended']),validUntil:z.iso.date().nullable()}),req.body);
    const company=resourceId(req.params.companyId);
    const item=await transaction(pool,async client=>{
      const {rowCount}=await client.query('SELECT 1 FROM company_profiles WHERE user_id=$1 FOR UPDATE',[company]);
      if(!rowCount) fail(404,'Company not found.');
      const {rows:[saved]}=await client.query(
        `INSERT INTO manual_subscriptions(company_id,plan,status,valid_until) VALUES($1,$2,$3,$4)
         ON CONFLICT(company_id) DO UPDATE SET plan=EXCLUDED.plan,status=EXCLUDED.status,valid_until=EXCLUDED.valid_until,updated_at=NOW()
         RETURNING *`,[company,data.plan,data.status,data.validUntil]);
      await audit(client,req.user.id,'subscription.updated',company,data);
      return saved;
    });
    res.json({item});
  });
  return router;
}
