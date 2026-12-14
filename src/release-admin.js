import { Router } from 'express';
import { z } from 'zod';
import { authenticationRequired,roleRequired } from './auth.js';
import { requireCompanyPermission } from './company-access.js';
import { transaction } from './db.js';
import { fail,validate } from './errors.js';
import { platformSettingsSchema,readSettings } from './platform-settings.js';
import { audit,csv,notify,notifyPlatformAdmins,resourceId } from './workflow-data.js';

const summaryQuery=`SELECT
  (SELECT count(*)::int FROM users WHERE role='developer' AND account_status='active') AS active_developers,
  (SELECT count(*)::int FROM company_profiles) AS companies,
  (SELECT count(*)::int FROM company_projects) AS projects,
  (SELECT count(*)::int FROM project_evaluations WHERE outcome='completed') AS completed_deliveries,
  (SELECT count(*)::int FROM hiring_interviews WHERE status='confirmed') AS scheduled_interviews,
  (SELECT count(*)::int FROM hiring_offers WHERE status='sent' AND expires_at>NOW()) AS open_offers,
  (SELECT count(*)::int FROM project_hires) AS hires,
  (SELECT count(*)::int FROM manual_purchases WHERE status='confirmed') AS confirmed_purchases,
  (SELECT count(*)::int FROM project_disputes WHERE status='open') AS open_disputes,
  (SELECT count(*)::int FROM contact_inquiries) AS contact_inquiries`;
const disputeQuery=`SELECT d.*,p.title,p.company_user_id,m.developer_id,cp.company_name
  FROM project_disputes d JOIN project_matches m ON m.id=d.match_id JOIN company_projects p ON p.id=m.project_id
  JOIN company_profiles cp ON cp.user_id=p.company_user_id`;

export function createDisputesRouter(pool,role) {
  const router=Router();
  router.use(authenticationRequired(pool),roleRequired(role));
  if(role==='company') router.use(requireCompanyPermission('evaluations:manage'));
  router.get('/',async(req,res)=>{
    const company=role==='company';
    const where=role==='admin'?'':' WHERE '+(company?'p.company_user_id':'m.developer_id')+'=$1';
    const args=role==='admin'?[]:[company?req.user.companyAccess.companyId:req.user.id];
    const {rows:items}=await pool.query(disputeQuery+where+' ORDER BY d.created_at DESC,d.id LIMIT 150',args);
    if(role==='admin') return res.json({items});
    const person=company?'p.company_user_id':'m.developer_id';
    const {rows:assignments}=await pool.query(
      `SELECT m.id,p.title,concat_ws(' ',u.first_name,u.last_name) AS developer_name
       FROM project_matches m JOIN company_projects p ON p.id=m.project_id JOIN users u ON u.id=m.developer_id
       WHERE m.status IN ('accepted','selected','hired') AND `+person+'=$1 ORDER BY p.created_at DESC LIMIT 150',args);
    res.json({items,assignments});
  });

  if(role==='admin') {
    router.put('/:id',async(req,res)=>{
      const data=validate(z.object({status:z.enum(['resolved','dismissed']),resolution:z.string().trim().min(5).max(3000)}),req.body);
      const item=await transaction(pool,async client=>{
        const {rows:[record]}=await client.query(disputeQuery+' WHERE d.id=$1 FOR UPDATE OF d',[resourceId(req.params.id)]);
        if(!record) fail(404,'Dispute not found.');
        if(record.status!=='open') fail(409,'This dispute has already been decided.');
        const {rows:[saved]}=await client.query(
          'UPDATE project_disputes SET status=$2,resolution=$3,resolved_by=$4,resolved_at=NOW() WHERE id=$1 RETURNING *',
          [record.id,data.status,data.resolution,req.user.id]);
        await audit(client,req.user.id,'dispute.'+data.status,record.id);
        const message='Dispute '+data.status+' for '+record.title+'.';
        await notify(client,{user:record.developer_id,key:'dispute:'+record.id+':decision',message,href:'/developer/disputes'});
        await notify(client,{user:record.company_user_id,company:record.company_user_id,key:'dispute:'+record.id+':decision',message,href:'/company/disputes'});
        return saved;
      });
      res.json({item});
    });
    return router;
  }

  router.post('/',async(req,res)=>{
    const data=validate(z.object({matchId:z.uuid(),reason:z.string().trim().min(5).max(240),evidence:z.string().trim().min(10).max(6000)}),req.body);
    const item=await transaction(pool,async client=>{
      const field=role==='company'?'p.company_user_id':'m.developer_id';
      const owner=role==='company'?req.user.companyAccess.companyId:req.user.id;
      const {rowCount}=await client.query(
        `SELECT 1 FROM project_matches m JOIN company_projects p ON p.id=m.project_id
         WHERE m.id=$1 AND m.status IN ('accepted','selected','hired') AND `+field+'=$2 FOR UPDATE OF m',[data.matchId,owner]);
      if(!rowCount) fail(404,'Assignment not found.');
      const open=await client.query("SELECT 1 FROM project_disputes WHERE match_id=$1 AND status='open'",[data.matchId]);
      if(open.rowCount) fail(409,'There is already an open dispute for this assignment.');
      const {rows:[saved]}=await client.query(
        'INSERT INTO project_disputes(match_id,opened_by,reason,evidence) VALUES($1,$2,$3,$4) RETURNING *',
        [data.matchId,req.user.id,data.reason,data.evidence]);
      await audit(client,req.user.id,'dispute.opened',saved.id);
      await notifyPlatformAdmins(client,{key:'dispute:'+saved.id,message:'A project dispute was opened.',href:'/admin/disputes'});
      return saved;
    });
    res.status(201).json({item});
  });
  return router;
}

export function createReleaseAdminRouter(pool) {
  const router=Router();
  router.use(authenticationRequired(pool),roleRequired('admin'));

  router.get('/accounts',async(req,res)=>{
    const {q,role}=validate(z.object({q:z.string().trim().max(120).default(''),role:z.enum(['developer','company']).optional()}),req.query);
    const {rows}=await pool.query(
      `SELECT u.id,u.role,u.email,u.first_name,u.last_name,u.account_status,cp.company_name,
        v.status AS verification_status,u.created_at FROM users u
        LEFT JOIN company_profiles cp ON cp.user_id=u.id LEFT JOIN account_verifications v ON v.user_id=u.id
        WHERE u.role IN ('developer','company') AND ($2::text IS NULL OR u.role=$2)
          AND ($1='' OR strpos(lower(concat_ws(' ',u.email,u.first_name,u.last_name,cp.company_name)),lower($1))>0)
        ORDER BY u.created_at DESC,u.id LIMIT 250`,[q,role??null]);
    res.json({items:rows});
  });

  router.put('/accounts/:id/status',async(req,res)=>{
    const data=validate(z.object({status:z.enum(['active','suspended']),reason:z.string().trim().min(5).max(1000)}),req.body);
    const id=resourceId(req.params.id);
    await transaction(pool,async client=>{
      const {rows:[user]}=await client.query("SELECT account_status FROM users WHERE id=$1 AND role IN ('developer','company') FOR UPDATE",[id]);
      if(!user) fail(404,'Account not found.');
      if(user.account_status===data.status) return;
      await client.query('UPDATE users SET account_status=$2,updated_at=NOW() WHERE id=$1',[id,data.status]);
      if(data.status==='suspended') {
        await client.query('DELETE FROM user_sessions WHERE user_id=$1',[id]);
        await client.query('DELETE FROM account_tokens WHERE user_id=$1',[id]);
      }
      await audit(client,req.user.id,'account.'+data.status,id,{reason:data.reason});
    });
    res.sendStatus(204);
  });

  router.get('/settings',async(_req,res)=>{
    const settings=await readSettings(pool);
    const {rows:history}=await pool.query('SELECT version,created_at,actor_id FROM platform_settings_versions ORDER BY version DESC LIMIT 30');
    res.json({settings,history});
  });
  router.put('/settings',async(req,res)=>{
    const {version,...data}=validate(platformSettingsSchema,req.body);
    const settings=await transaction(pool,async client=>{
      await client.query('SELECT pg_advisory_xact_lock(16028)');
      const current=await readSettings(client);
      if(current.version!==version) fail(409,'Settings changed. Reload and try again.');
      await client.query('INSERT INTO platform_settings_versions(version,settings,actor_id) VALUES($1,$2,$3)',
        [version+1,JSON.stringify(data),req.user.id]);
      await audit(client,req.user.id,'settings.updated',null,{version:version+1});
      return {version:version+1,...data};
    });
    res.json({settings});
  });

  router.get('/reports',async(_req,res)=>{
    const {rows:[metrics]}=await pool.query(summaryQuery);
    const {rows:contacts}=await pool.query('SELECT * FROM contact_inquiries ORDER BY created_at DESC LIMIT 50');
    const {rows:auditHistory}=await pool.query(
      `SELECT a.id,a.action,a.subject_id,a.detail,a.created_at,concat_ws(' ',u.first_name,u.last_name) AS actor
       FROM platform_audit a JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 100`);
    res.json({metrics,contacts,auditHistory});
  });
  router.get('/reports/export.csv',async(_req,res)=>{
    const {rows:[metrics]}=await pool.query(summaryQuery);
    csv(res,'weconnect-reports.csv',Object.entries(metrics).map(([metric,total])=>({metric,total})),['metric','total']);
  });
  router.get('/audit/export.csv',async(_req,res)=>{
    const {rows}=await pool.query('SELECT id,actor_id,action,subject_id,created_at FROM platform_audit ORDER BY id DESC LIMIT 5000');
    csv(res,'weconnect-audit.csv',rows,['id','actor_id','action','subject_id','created_at']);
  });
  return router;
}
