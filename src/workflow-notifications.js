import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { authenticationRequired } from './auth.js';
import { transaction } from './db.js';
import { fail, validate } from './errors.js';
import { notifyPlatformAdmins, resourceId } from './workflow-data.js';

export function createWorkflowInbox(pool) {
  const router = Router();
  router.use(authenticationRequired(pool));
  const context = req => [req.user.id, req.user.companyAccess?.companyId ?? null];
  router.get('/', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id,message,href,read_at,created_at FROM workflow_notifications
       WHERE user_id=$1 AND (company_id IS NULL OR company_id=$2) ORDER BY created_at DESC LIMIT 100`, context(req));
    const { rows: [preference] } = await pool.query('SELECT email_enabled FROM workflow_preferences WHERE user_id=$1',[req.user.id]);
    res.json({ items: rows, emailEnabled: preference?.email_enabled ?? false });
  });
  router.put('/preferences', async (req, res) => {
    const { emailEnabled } = validate(z.object({emailEnabled:z.boolean()}), req.body);
    await pool.query(
      `INSERT INTO workflow_preferences(user_id,email_enabled) VALUES($1,$2)
       ON CONFLICT(user_id) DO UPDATE SET email_enabled=EXCLUDED.email_enabled`, [req.user.id,emailEnabled]);
    res.json({ emailEnabled });
  });
  router.post('/:id/read', async (req,res) => {
    const { rowCount } = await pool.query(
      `UPDATE workflow_notifications SET read_at=COALESCE(read_at,NOW())
       WHERE user_id=$1 AND (company_id IS NULL OR company_id=$2) AND id=$3`, [...context(req),resourceId(req.params.id)]);
    if (!rowCount) fail(404,'Notification not found.');
    res.sendStatus(204);
  });
  return router;
}

const inquirySchema = z.object({
  name:z.string().trim().min(2).max(160),
  email:z.email().trim().max(254),
  subject:z.string().trim().min(3).max(180),
  message:z.string().trim().min(10).max(4000),
});

export function createContactRouter(pool) {
  const router = Router();
  router.post('/', rateLimit({windowMs:60*60*1000,limit:8,standardHeaders:'draft-8',legacyHeaders:false}), async (req,res) => {
    const {name,email,subject,message}=validate(inquirySchema,req.body);
    const receipt = await transaction(pool,async client => {
      const {rows:[{id}]}=await client.query(
        'INSERT INTO contact_inquiries(name,email,subject,message) VALUES($1,$2,$3,$4) RETURNING id',
        [name,email.toLowerCase(),subject,message]);
      await client.query('INSERT INTO workflow_mail(recipient,subject,body) VALUES($1,$2,$3)',
        [email,'WeConnect enquiry received','We received your enquiry. Your reference is ' + id + '.']);
      await notifyPlatformAdmins(client,{key:'contact:'+id,message:'A contact inquiry has arrived.',href:'/admin/reports'});
      return id;
    });
    res.status(201).json({reference:receipt});
  });
  return router;
}

export async function sendPendingWorkflowMail(pool,sendMail) {
  for (let count=0;count<10;count++) {
    const {rows:[job]}=await pool.query(
      `UPDATE workflow_mail SET lease_until=NOW()+INTERVAL '1 minute', attempts=attempts+1
       WHERE id=(SELECT id FROM workflow_mail WHERE sent_at IS NULL AND attempts<5 AND available_at<=NOW()
         AND (lease_until IS NULL OR lease_until<NOW()) ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING *`);
    if (!job) return;
    try {
      if (job.notification_id) {
        const {rowCount}=await pool.query(
          `SELECT 1 FROM workflow_notifications n JOIN workflow_preferences p ON p.user_id=n.user_id
           JOIN users u ON u.id=n.user_id
           WHERE n.id=$1 AND p.email_enabled AND u.account_status='active' AND u.email_verified_at IS NOT NULL
             AND (n.company_id IS NULL OR n.user_id=n.company_id OR EXISTS (
               SELECT 1 FROM company_team_members m WHERE m.company_id=n.company_id
                 AND m.member_user_id=n.user_id AND m.status='active'))`,[job.notification_id]);
        if (rowCount) await sendMail({to:job.recipient,subject:job.subject,text:job.body});
      } else {
        await sendMail({to:job.recipient,subject:job.subject,text:job.body});
      }
      await pool.query('UPDATE workflow_mail SET sent_at=NOW(),lease_until=NULL WHERE id=$1',[job.id]);
    } catch {
      await pool.query(
        "UPDATE workflow_mail SET lease_until=NULL,available_at=NOW()+attempts*INTERVAL '5 minutes' WHERE id=$1",[job.id]);
    }
  }
}
