import { after,before,test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { testDatabase } from './helpers/database.js';
import { readSourceZip } from '../src/github-archive.js';

const origin='http://localhost:3000';
const config={webOrigins:[origin],appUrl:origin,authLimit:100,sessionDays:7,secureCookies:false};
const password='GitHubFixture2026!';
const write=(actor,path,body={})=>actor.post('/api'+path).set('Origin',origin).send(body);
const sourceFiles=[];
const invites=[];
const github={
  ready:true,
  installUrl:'https://github.com/apps/test-publisher/installations/new',
  authorizationUrl:(state,challenge)=>{
    assert.match(challenge,/^[a-z0-9_-]{43}$/i);
    return 'https://github.com/login/oauth/authorize?state='+state;
  },
  async connect(code,verifier,organization){
    assert.match(verifier,/^[a-z0-9_-]{43}$/i);
    assert.equal(code,'mock-authorization');
    return organization?{id:'200',accountId:'201',login:organization,type:'Organization',reviewerId:'202'}
      :{id:'100',accountId:'101',login:'developer',type:'User'};
  },
  async publish(connection,reservation,files,message){
    sourceFiles.push({connection,reservation,files,message});
    const sha=String(sourceFiles.length).padStart(40,'0');
    const repositoryId=String(connection.installation_id)+String(reservation.kind==='milestone'?1:2);
    return {repositoryId,sha,url:'https://github.com/'+connection.github_login+'/'+reservation.repository_name+'/commit/'+sha};
  },
  async companyReviewer(company){
    assert.equal(company.github_login,'team-example');
    assert.equal(String(company.github_user_id),'202');
    return {id:'202',login:'company-owner'};
  },
  async inviteCollaborator(connection,publication,reviewer){
    assert.equal(connection.github_login,'developer');
    const alreadyInvited=invites.some(invite=>invite.publication.repository_name===publication.repository_name);
    invites.push({publication,reviewer});
    return alreadyInvited?'pending':'sent';
  },
};

function zipEntry(path,text,offset) {
  const filename=Buffer.from(path);
  const content=Buffer.from(text);
  const checksum=crc32(content);
  const local=Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20,4);
  local.writeUInt16LE(0x800,6);
  local.writeUInt32LE(checksum,14);
  local.writeUInt32LE(content.length,18);
  local.writeUInt32LE(content.length,22);
  local.writeUInt16LE(filename.length,26);
  const central=Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20,4);
  central.writeUInt16LE(20,6);
  central.writeUInt16LE(0x800,8);
  central.writeUInt32LE(checksum,16);
  central.writeUInt32LE(content.length,20);
  central.writeUInt32LE(content.length,24);
  central.writeUInt16LE(filename.length,28);
  central.writeUInt32LE(offset,42);
  return {local:Buffer.concat([local,filename,content]),central:Buffer.concat([central,filename])};
}

function zipText(path,text,extras={}) {
  const entries=[];
  let offset=0;
  for (const [filePath,content] of [[path,text],...Object.entries(extras)]) {
    const entry=zipEntry(filePath,content,offset);
    entries.push(entry);
    offset+=entry.local.length;
  }
  const central=Buffer.concat(entries.map(entry=>entry.central));
  const footer=Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50);
  footer.writeUInt16LE(entries.length,8);
  footer.writeUInt16LE(entries.length,10);
  footer.writeUInt32LE(central.length,12);
  footer.writeUInt32LE(offset,16);
  return Buffer.concat([...entries.map(entry=>entry.local),central,footer]);
}

let fixture,developer,company,outsider,admin,matchId,projectId,phases;
before(async()=>{
  fixture=await testDatabase();
  const pool=fixture.pool;
  for(const name of ['003_developer_growth','008_company_marketplace','010_project_delivery_and_performance','016_release_workflows','017_private_source_archives','021_github_publishing','022_github_milestone_collaboration','022_github_milestone_collaboration']){
    await fixture.db.exec(await readFile(new URL('../database/'+name+'.sql',import.meta.url),'utf8'));
  }
  const app=createApp({pool,config,github,sendMail:async()=>{}});
  const hash=await hashPassword(password);
  async function user(role,name){
    const email=name+'@example.test';
    const {rows:[{id}]}=await pool.query("INSERT INTO users(role,email,password_hash,first_name,email_verified_at) VALUES($1,$2,$3,$4,NOW()) RETURNING id",[role,email,hash,name]);
    if(role==='company') await pool.query("INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title) VALUES($1,$2,'https://example.test','Technology','1-10','Amman',$2,'Owner')",[id,name]);
    if(role==='developer') await pool.query('INSERT INTO developer_profiles(user_id) VALUES($1)',[id]);
    if(role!=='admin') await pool.query("INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')",[id]);
    const agent=request.agent(app);
    await write(agent,'/auth/login',{role,email,password}).expect(200);
    return {agent,id};
  }
  company=await user('company','company');
  outsider=await user('company','outsider');
  developer=await user('developer','developer');
  admin=await user('admin','admin');
  const {rows:[project]}=await pool.query("INSERT INTO company_projects(company_user_id,title,project_type,status,created_by) VALUES($1,'GitHub delivery','paid','active',$1) RETURNING id",[company.id]);
  projectId=project.id;
  await pool.query('INSERT INTO project_briefs(project_id,budget) VALUES($1,900)',[projectId]);
  const {rows:[match]}=await pool.query("INSERT INTO project_matches(project_id,developer_id,rank,total_score,status) VALUES($1,$2,1,90,'accepted') RETURNING id",[projectId,developer.id]);
  matchId=match.id;
  ({rows:phases}=await pool.query("INSERT INTO project_milestones(project_id,position,title) VALUES($1,1,'Milestone one'),($1,2,'Milestone two') RETURNING id",[projectId]));
});
after(async()=>fixture?.pool.end());

test('publishing validates source archives without executing their contents',async()=>{
  const [{path,text}]=await readSourceZip(zipText('src/main.js','export const source = 42;'));
  assert.equal(path,'src/main.js');
  assert.equal(text,'export const source = 42;');
  await assert.rejects(readSourceZip(zipText('.env','EXAMPLE=private')),/Remove private configuration/);
  await assert.rejects(readSourceZip(zipText('node_modules/test/index.js','test')),/Leave Git metadata/);
  await assert.rejects(readSourceZip(Buffer.from('invalid archive')),/Unable to read/);
});

test('pre-payment review invites share an isolated milestone while source purchases still require confirmation',async()=>{
  async function connect(actor,data,location,checkSingleUse=false){
    const {url}=(await write(actor,'/github/connect',data).expect(200)).body;
    const state=new URL(url).searchParams.get('state');
    const callback='/api/github/callback?code=mock-authorization&state='+state;
    if (checkSingleUse) await outsider.agent.get(callback).expect(400);
    await actor.get(callback).expect(303).expect('Location',location);
    if (checkSingleUse) await actor.get(callback).expect(400);
  }
  await write(developer.agent,'/github/connect',{context:'https://example.test/redirect'}).expect(400);
  await connect(developer.agent,{context:'signup'},'/developer/github-setup?github=connected',true);
  await connect(company.agent,{organization:'team-example',context:'signup'},'/company/github-setup?github=connected');
  await connect(developer.agent,{context:'settings'},'/developer/settings?github=connected');
  await connect(developer.agent,{assignmentId:matchId},'/developer/projects/'+matchId+'?github=connected');
  await connect(company.agent,{organization:'team-example'},'/company/payments?github=connected');
  const status=(await company.agent.get('/api/github/status').expect(200)).body;
  assert.equal(status.login,'team-example');
  assert.equal('token' in status,false);
  const versions=[];
  const invitePath='/engagements/'+matchId+'/phases/'+phases[1].id+'/github-invite';
  await write(developer.agent,invitePath).expect(409);
  const customLicense='Copyright Fixture Developer. Distributed under the project agreement.';
  for (const [index,phase] of phases.entries()) {
    const extras=index===0?{}:{'LICENSE.md':customLicense};
    const commit=(await developer.agent.post('/api/engagements/'+matchId+'/phases/'+phase.id+'/publish').set('Origin',origin)
      .field('payload',JSON.stringify({revision:0,checked:true,summary:'Milestone snapshot',demoUrl:''}))
      .attach('file',zipText('src/main.js','export const step = '+(index+1)+';',extras),{filename:'project.zip',contentType:'application/zip'})
      .expect(200)).body;
    versions.push(commit.version.id);
    assert.match(commit.commitUrl,/^https:\/\/github\.com\/developer\/weconnect-github-delivery-\w+\/commit\/[0-9]{40}$/);
  }
  assert.equal(sourceFiles[0].reservation.repository_name,sourceFiles[1].reservation.repository_name);
  assert.match(sourceFiles[0].files.find(file=>file.path==='LICENSE')?.text||'',/All rights reserved/);
  assert.deepEqual(sourceFiles[1].files.map(({path,text})=>[path,text]),[
    ['src/main.js','export const step = 2;'],['LICENSE.md',customLicense],
  ]);
  const developerView=(await developer.agent.get('/api/engagements/'+matchId).expect(200)).body;
  assert.ok(developerView.phases.every(item=>item.repository_url.includes('/commit/')));
  assert.equal(developerView.phases[1].githubShare.reason,null);
  assert.equal(invites.length,0);
  const companyView=(await company.agent.get('/api/company/projects/'+projectId+'/delivery').expect(200)).body;
  assert.ok(companyView.submissions.every(item=>item.has_repository&&!item.repository_url));
  await write(company.agent,invitePath).expect(403);
  const {body:invite}=await write(developer.agent,invitePath,{login:'unrelated-account'}).expect(200);
  assert.deepEqual(invite,{status:'sent',login:'company-owner'});
  assert.notEqual(invites[0].publication.repository_name,sourceFiles[0].reservation.repository_name);
  assert.equal(sourceFiles.at(-1).reservation.kind,'paid-milestone-share');
  assert.equal(sourceFiles.at(-1).files[0].text,'export const step = 2;');
  assert.equal(sourceFiles.at(-1).files.find(file=>file.path==='LICENSE.md')?.text,customLicense);
  const publishCount=sourceFiles.length;
  const {body:retry}=await write(developer.agent,invitePath).expect(200);
  assert.equal(retry.status,'pending');
  assert.equal(sourceFiles.length,publishCount);
  const {rubric}=(await company.agent.get('/api/company/projects/'+projectId+'/rubric').expect(200)).body;
  await write(company.agent,'/company/projects/'+projectId+'/assignments/'+matchId+'/evaluation',{
    rubricVersion:rubric.version,scores:Object.fromEntries(rubric.criteria.map(item=>[item.key,4])),
    submissionIds:versions,feedback:'The project was delivered.',outcome:'completed',
  }).expect(200);
  const {item:invoice}=(await write(company.agent,'/company/finance/invoices',{matchId,currency:'JOD'}).expect(201)).body;
  const endpoint='/company/finance/'+invoice.id;
  await write(company.agent,endpoint+'/github').expect(404);
  await company.agent.get('/api'+endpoint+'/source').expect(404);
  await write(admin.agent,'/admin/finance/'+invoice.id+'/action',{action:'confirm',reference:'GitHub test payment'}).expect(200);
  await write(outsider.agent,endpoint+'/github').expect(404);
  const {commitUrl}=(await write(company.agent,endpoint+'/github').expect(200)).body;
  assert.match(commitUrl,/^https:\/\/github\.com\/team-example\//);
  assert.equal(sourceFiles.at(-1).files[0].text,'export const step = 2;');
  assert.equal(sourceFiles.at(-1).files.find(file=>file.path==='LICENSE.md')?.text,customLicense);
  const owned=(await company.agent.get('/api'+endpoint+'/source').expect(200)).body;
  assert.equal(owned.publication.commitUrl,commitUrl);
  await write(admin.agent,'/admin/finance/'+invoice.id+'/action',{action:'reverse',reference:'GitHub test reversal'}).expect(200);
  await write(company.agent,endpoint+'/github').expect(404);
  await fixture.pool.query("UPDATE company_projects SET project_type='training' WHERE id=$1",[projectId]);
  await write(developer.agent,invitePath).expect(200);
  assert.equal(invites.at(-1).publication.repository_name,sourceFiles[0].reservation.repository_name);
});
