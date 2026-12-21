import { createHash,randomBytes } from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { authenticationRequired } from './auth.js';
import { fail,validate } from './errors.js';
import { transaction } from './db.js';

const hash = (value,encoding='hex') => createHash('sha256').update(value).digest(encoding);
const organization = z.string().trim().max(39).regex(/^[a-z\d]+(?:-[a-z\d]+)*$/i);
const connectionInput=z.object({organization:organization.optional(),assignmentId:z.uuid().optional(),purchaseId:z.uuid().optional(),context:z.enum(['signup','settings']).optional()});
const licenseFilename = /^(?:licen[cs]e|copying)(?:[.-][^/]+)?$/i;
const reviewLicense = `WeConnect Source Review Notice

Copyright is retained by the respective rights holders. All rights reserved.

This submission may be inspected for project review. Use, modification, or
redistribution beyond that review requires permission from the rights holder
or authorization under a separate agreement or applicable license.

Existing licenses continue to govern the files they cover.
`;

function withSourceLicense(files) {
  const firstDirectory = files[0].path.split('/', 1)[0] + '/';
  const wrapper = files.every(file => file.path.startsWith(firstDirectory)) ? firstDirectory : '';
  if (files.some(({path}) => licenseFilename.test(path) || (wrapper && licenseFilename.test(path.slice(wrapper.length))))) {
    return files;
  }

  const rootNames = new Set(files.map(file => file.path.split('/', 1)[0].toLowerCase()));
  let path = 'LICENSE';
  for (let suffix = 1; rootNames.has(path.toLowerCase()); suffix++) path = 'LICENSE-' + suffix;
  return [...files, {path, text: reviewLicense, content: Buffer.from(reviewLicense)}];
}

async function hasSchema(client) {
  const {rows:[row]}=await client.query("SELECT to_regclass('public.github_connections') IS NOT NULL AS available");
  return row.available;
}

export async function milestoneCollaborationAvailable(client,github) {
  if (!github?.ready) return false;
  const {rows:[row]}=await client.query("SELECT to_regclass('public.github_company_reviewers') IS NOT NULL AS available");
  return row.available;
}

function ownerFor(user) {
  if (user.role==='developer') return user.id;
  if (user.role==='company'&&user.companyAccess?.permissions.includes('company:manage')&&user.companyAccess.permissions.includes('finance:view')) {
    return user.companyAccess.companyId;
  }
  fail(403,'Your role cannot connect or publish to GitHub.');
}

async function requirePublishing(client,github) {
  if (!github.ready || !(await hasSchema(client))) fail(503,'GitHub publishing requires the WeConnect GitHub App and database migration.');
}

export function createGitHubConnectionRouter(pool,github) {
  const router=Router();
  const limit=rateLimit({windowMs:15*60*1000,limit:15,standardHeaders:'draft-8',legacyHeaders:false});
  router.use(authenticationRequired(pool));

  router.get('/status',async(req,res)=>{
    const owner=ownerFor(req.user);
    const available=github.ready&&await hasSchema(pool);
    const {rows:[connection]}=available?await pool.query('SELECT github_login FROM github_connections WHERE owner_id=$1',[owner]):{rows:[]};
    const collaboration=available && req.user.role==='company' && await milestoneCollaborationAvailable(pool,github);
    const {rows:[reviewer]}=collaboration
      ? await pool.query('SELECT 1 FROM github_company_reviewers WHERE company_id=$1',[owner])
      : {rows:[]};
    res.json({available,login:connection?.github_login||null,installUrl:available?github.installUrl:null,
      reconnectForInvites:Boolean(collaboration && connection && !reviewer)});
  });

  router.post('/connect',limit,async(req,res)=>{
    const owner=ownerFor(req.user);
    await requirePublishing(pool,github);
    const data=validate(connectionInput,req.body);
    if (req.user.role==='company'&&!data.organization) fail(400,'Enter your GitHub organization name.');
    const state=randomBytes(32).toString('hex');
    const verifier=randomBytes(32).toString('base64url');
    const rolePath='/'+req.user.role;
    const returnPath=data.context==='signup'?rolePath+'/github-setup'
      :data.context==='settings'?rolePath+'/settings'
      :req.user.role==='company'?'/company/payments'+(data.purchaseId?'#payout-'+data.purchaseId:'')
      :data.assignmentId?'/developer/projects/'+data.assignmentId:'/developer/projects';
    await pool.query('DELETE FROM github_connection_requests WHERE expires_at<=NOW()');
    await pool.query(`INSERT INTO github_connection_requests(state_hash,actor_id,owner_id,github_login,verifier,return_path)
      VALUES($1,$2,$3,$4,$5,$6)`,[hash(state),req.user.id,owner,req.user.role==='company'?data.organization:null,verifier,returnPath]);
    res.json({url:github.authorizationUrl(state,hash(verifier,'base64url'))});
  });

  router.get('/callback',limit,async(req,res)=>{
    const owner=ownerFor(req.user);
    await requirePublishing(pool,github);
    const state=req.query.state;
    if (typeof state!=='string'||!(/^[a-f0-9]{64}$/.test(state))) fail(400,'Restart the GitHub connection from WeConnect.');
    const {rows:[pending]}=await pool.query(`DELETE FROM github_connection_requests WHERE state_hash=$1 AND actor_id=$2
      AND owner_id=$3 AND expires_at>NOW() RETURNING github_login,verifier,return_path`,[hash(state),req.user.id,owner]);
    if (!pending) fail(400,'The GitHub connection expired. Restart it from WeConnect.');
    const target=new URL(pending.return_path,'http://weconnect.local');
    try {
      if (typeof req.query.code!=='string'||req.query.code.length>512) fail(400,'GitHub did not authorize the connection.');
      const installed=await github.connect(req.query.code,pending.verifier,pending.github_login);
      await transaction(pool,async client=>{
        await client.query(`INSERT INTO github_connections(owner_id,installation_id,github_owner_id,github_login,github_type,connected_by)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(owner_id) DO UPDATE SET installation_id=EXCLUDED.installation_id,
        github_owner_id=EXCLUDED.github_owner_id,github_login=EXCLUDED.github_login,github_type=EXCLUDED.github_type,
        connected_by=EXCLUDED.connected_by,connected_at=NOW()`,[owner,installed.id,installed.accountId,installed.login,installed.type,req.user.id]);
        if (installed.type==='Organization' && installed.reviewerId && await milestoneCollaborationAvailable(client,github)) {
          await client.query(`INSERT INTO github_company_reviewers(company_id,github_user_id) VALUES($1,$2)
            ON CONFLICT(company_id) DO UPDATE SET github_user_id=EXCLUDED.github_user_id`,[owner,installed.reviewerId]);
        }
      });
      target.searchParams.set('github','connected');
    } catch {
      target.searchParams.set('github','connect-error');
    }
    res.redirect(303,target.pathname+target.search+target.hash);
  });

  return router;
}

async function connectionFor(client,github,user) {
  const owner=ownerFor(user);
  await requirePublishing(client,github);
  const {rows:[connection]}=await client.query('SELECT * FROM github_connections WHERE owner_id=$1',[owner]);
  if (!connection) fail(409,'Connect your GitHub account before publishing.');
  return connection;
}

export async function readPublication(client,github,user,kind,id) {
  if (!github?.ready||!(await hasSchema(client))) return null;
  const owner=user.companyAccess?.companyId??user.id;
  const {rows:[record]}=await client.query(`SELECT c.github_login,p.repository_name,p.last_commit
    FROM github_connections c JOIN github_publications p ON p.installation_id=c.installation_id
    WHERE c.owner_id=$1 AND p.kind=$2 AND p.subject_id=$3 AND p.last_commit IS NOT NULL`,[owner,kind,id]);
  return record?{commitUrl:'https://github.com/'+record.github_login+'/'+record.repository_name+'/commit/'+record.last_commit}:null;
}

export async function reservePublication(pool,github,user,kind,subjectId,title) {
  const connection=await connectionFor(pool,github,user);
  const slug=title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,44)||'project';
  const name='weconnect-'+slug+'-'+randomBytes(8).toString('hex');
  await pool.query(`INSERT INTO github_publications(kind,subject_id,installation_id,repository_name)
    VALUES($1,$2,$3,$4) ON CONFLICT(kind,subject_id,installation_id) DO NOTHING`,[kind,subjectId,connection.installation_id,name]);
  return connection;
}

export async function publishSource(client,github,user,kind,id,expectedConnection,files,message) {
  // Validate the connection again before sending any code.
  const connection=await connectionFor(client,github,user);
  if (connection.installation_id!==expectedConnection.installation_id) fail(409,'Your GitHub connection changed. Retry publishing.');
  const keys=[kind,id,connection.installation_id];
  const {rows:[reservation]}=await client.query(`SELECT * FROM github_publications
    WHERE kind=$1 AND subject_id=$2 AND installation_id=$3 FOR UPDATE`,keys);
  if (!reservation) fail(409,'Retry publishing to finish setting up the private repository.');
  const publication=await github.publish(connection,reservation,withSourceLicense(files),message);
  await client.query(`UPDATE github_publications SET github_repository_id=$4,last_commit=$5
    WHERE kind=$1 AND subject_id=$2 AND installation_id=$3`,[...keys,publication.repositoryId,publication.sha]);
  return publication;
}
