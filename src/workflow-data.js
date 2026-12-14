import { fail, validId } from './errors.js';

export function resourceId(id) {
  if (!validId(id)) fail(404, 'Record not found.');
  return id;
}

export async function audit(client, actor, action, subject = null, detail = {}) {
  await client.query('INSERT INTO platform_audit(actor_id,action,subject_id,detail) VALUES($1,$2,$3,$4)',
    [actor, action, subject, JSON.stringify(detail)]);
}

export async function notify(client, { user, company = null, key, message, href }) {
  if (!user) return;
  const { rows: [event] } = await client.query(
    `INSERT INTO workflow_notifications(user_id,company_id,event_key,message,href)
     VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,event_key) DO NOTHING RETURNING id`,
    [user, company, key, message, href],
  );
  if (!event) return;
  await client.query(
    `INSERT INTO workflow_mail(notification_id,recipient,subject,body)
     SELECT $2,u.email,'WeConnect update',$3
     FROM users u JOIN workflow_preferences p ON p.user_id=u.id
     WHERE u.id=$1 AND u.account_status='active' AND u.email_verified_at IS NOT NULL AND p.email_enabled`,
    [user, event.id, message],
  );
}

export async function notifyCompanyTeam(client,event,roles) {
  const {rows}=await client.query(
    `SELECT member_user_id AS id FROM company_team_members m JOIN users u ON u.id=m.member_user_id
     WHERE m.company_id=$1 AND m.status='active' AND m.team_role=ANY($2::text[]) AND u.account_status='active'`,
    [event.company,roles],
  );
  const recipients=new Set([event.user,...rows.map(row=>row.id)]);
  for(const user of recipients) await notify(client,{...event,user});
}

export async function notifyPlatformAdmins(client,event) {
  const {rows}=await client.query("SELECT id FROM users WHERE role='admin' AND account_status='active'");
  for(const {id} of rows) await notify(client,{...event,user:id});
}

export async function notifyProjectActivity(client,event,roles) {
  const {rows:[schema]}=await client.query("SELECT to_regclass('public.workflow_notifications') IS NOT NULL AS available");
  if (!schema.available) return;
  if (roles) await notifyCompanyTeam(client,event,roles);
  else await notify(client,event);
}

export function csv(res, name, rows, fields) {
  const quote = input => {
    let value = String(input ?? '');
    if (/^[\s\u0000-\u001f]*[=+\-@]|^[\r\n\t]/.test(value)) value = "'" + value;
    return '"' + value.replaceAll('"', '""') + '"';
  };
  const lines = [fields.map(quote).join(','), ...rows.map(row => fields.map(field => quote(row[field])).join(','))];
  res.attachment(name).type('text/csv').send(lines.join('\r\n'));
}
