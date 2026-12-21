import { after,before,test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { testDatabase } from './helpers/database.js';
import { sendPendingWorkflowMail } from '../src/workflow-notifications.js';
import { analyzeProjectBrief } from '../src/ai/company-workflows.js';
import { groqJson } from '../src/ai/groq.js';

const origin='http://localhost:3000';
const password='ReleaseTestOnly2026!';
const config={webOrigins:[origin],appUrl:origin,authLimit:1000,sessionDays:7,secureCookies:false};
const send=(agent,method,path,body={})=>agent[method]('/api'+path).set('Origin',origin).send(body);
let fixture,app,owner,outsider,developer,admin,project,match,versionId,archive;
const hasAction=async (actor,key)=>(await actor.agent.get('/api/actions').expect(200)).body.items.some(item=>item.key===key);
let aiMode = 'success';
const aiInputs = [];
const validSuggestion = {
  careerPath: 'Backend Developer', difficulty: 'Intermediate', weeklyHours: 16,
  skills: ['Node.js', 'PostgreSQL'], functional: ['Record and search equipment'], technical: ['Build a REST API'],
};

async function workflowModel({ messages }) {
  const input = JSON.parse(messages[1].content);
  aiInputs.push(input);
  if (aiMode === 'timeout') throw new DOMException('Simulated timeout', 'TimeoutError');
  if (aiMode === 'provider-limit') throw new Error('Groq returned 429.');
  if (Array.isArray(input)) {
    return { selections: input.map(({ candidate }) => ({
      candidate,
      evidence: aiMode === 'invalid' ? ['verifiedSkills'] : ['companyDelivery', 'availability'],
    })) };
  }
  if (aiMode === 'partially-invalid') return { careerPath: 'Backend Developer', weeklyHours: 100, skills: ['Node.js', 'Node.js'], functional: ['Record equipment', 1] };
  return aiMode === 'invalid' ? { weeklyHours: 100 } : validSuggestion;
}

before(async()=>{
  fixture=await testDatabase();
  const base=await readFile(new URL('../database/003_developer_growth.sql',import.meta.url),'utf8');
  await fixture.db.exec(base);
  for(const name of ['008_company_marketplace','010_project_delivery_and_performance','011_matching_dossiers','012_project_matching_settings','013_cv_extraction_status','014_match_run_audit','015_profile_suggestions','016_release_workflows','016_release_workflows','017_private_source_archives','017_private_source_archives','020_paid_project_hire_offers','020_paid_project_hire_offers']) {
    await fixture.db.exec(await readFile(new URL('../database/'+name+'.sql',import.meta.url),'utf8'));
  }
  app=createApp({
    pool:fixture.pool,config,sendMail:async()=>{},logger:{error(code,detail){console.error(code,detail);}},
    workflowAi:{model:workflowModel,limit:4},
  });
  const hash=await hashPassword(password);
  async function make(role,name) {
    const email=name.toLowerCase()+'@release.example.test';
    const {rows:[{id}]}=await fixture.pool.query(
      'INSERT INTO users(role,email,password_hash,first_name,email_verified_at) VALUES($1,$2,$3,$4,NOW()) RETURNING id',[role,email,hash,name]);
    if(role==='company') await fixture.pool.query(
      "INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title) VALUES($1,$2,'https://example.test','Technology','1-10','Amman','Owner','Owner')",[id,name]);
    if(role==='developer') await fixture.pool.query(
      "INSERT INTO developer_profiles(user_id,career_path,skills,weekly_hours) VALUES($1,'Full-Stack Developer',ARRAY['React'],20)",[id]);
    if(role!=='admin') await fixture.pool.query("INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')",[id]);
    const agent=request.agent(app);
    await send(agent,'post','/auth/login',{role,email,password}).expect(200);
    return {agent,id,email};
  }
  owner=await make('company','Owner');
  outsider=await make('company','Outsider');
  developer=await make('developer','Developer');
  admin=await make('admin','Admin');
  const {rows:[projectRow]}=await fixture.pool.query(
    "INSERT INTO company_projects(company_user_id,title,project_type,status,created_by) VALUES($1,'Release test','paid','active',$1) RETURNING id",[owner.id]);
  project=projectRow.id;
  await fixture.pool.query('INSERT INTO project_briefs(project_id,budget) VALUES($1,1000)',[project]);
  const {rows:[matchRow]}=await fixture.pool.query(
    "INSERT INTO project_matches(project_id,developer_id,rank,total_score,status) VALUES($1,$2,1,90,'accepted') RETURNING id",[project,developer.id]);
  match=matchRow.id;
  const {rows:[milestone]}=await fixture.pool.query("INSERT INTO project_milestones(project_id,position,title) VALUES($1,1,'Source evidence') RETURNING id",[project]);
  const {rows:[submission]}=await fixture.pool.query("INSERT INTO phase_submissions(match_id,milestone_id,summary) VALUES($1,$2,'Completed source') RETURNING id",[match,milestone.id]);
  const {rows:[saved]}=await fixture.pool.query(
    "INSERT INTO project_submission_versions(submission_id,version,checked,summary,repository_url) VALUES($1,1,TRUE,'Completed source','https://example.test/private-source') RETURNING id",[submission.id]);
  versionId=saved.id;
  await fixture.pool.query('INSERT INTO project_phase_progress(match_id,milestone_id) VALUES($1,$2)',[match,milestone.id]);
  const archiveContent=Buffer.from('UEsDBAoAAAAAAO1BcVsAAAAAAAAAAAAAAAAGAAAAc3JjL1BLAQIeAwoAAAAAAO1BcVsAAAAAAAAAAAAAAAAGAAAAAAAAAAAAEADtQQAAAABzcmMvUEsFBgAAAAABAAEANAAAACQAAAAAAA==','base64');
  const {rows:[file]}=await fixture.pool.query(
    "INSERT INTO project_evidence_files(match_id,milestone_id,submission_version_id,original_name,mime_type,byte_size,content) VALUES($1,$2,$3,'source.zip','application/zip',$4,$5) RETURNING id",
    [match,milestone.id,versionId,archiveContent.length,archiveContent]);
  archive=file.id;
  await fixture.pool.query(
    "INSERT INTO project_evaluations(match_id,reviewer_id,rubric_version,rubric,scores,feedback,submission_evidence,score,requirements_accuracy,on_time,outcome) VALUES($1,$2,1,'{}','{}','Reviewed',$3,90,90,TRUE,'completed')",
    [match,owner.id,JSON.stringify([{version_id:versionId}])]);
});
after(async()=>fixture?.pool.end());

test('brief analysis uses selected draft fields and applies only through a revision-checked save',async()=>{
  const endpoint = '/company/projects/analyze-brief';
  const draft = {
    title: 'Equipment inventory', description: 'Build a small app to record and search equipment.',
    projectType: 'paid', draft: true, careerPath: 'Full-Stack Developer', skills: 'React',
    functional: 'Record equipment', technologies: 'Node.js', budget: 321, durationWeeks: 3,
  };
  await send(request(app),'post',endpoint,draft).expect(401);
  await send(developer.agent,'post',endpoint,draft).expect(403);
  const created = (await send(owner.agent,'post','/company/projects',draft).expect(201)).body;
  const result = (await send(owner.agent,'post',endpoint,draft).expect(200)).body;
  assert.deepEqual(result,{source:'ai',suggestion:validSuggestion});
  assert.equal(aiInputs.at(-1).title,draft.title);
  assert.ok(!Object.hasOwn(aiInputs.at(-1),'budget'));
  assert.equal(aiInputs.length,1);
  const draftPath = '/company/projects/'+created.project.id;
  const unchanged = (await owner.agent.get('/api'+draftPath).expect(200)).body;
  assert.deepEqual(unchanged.brief.skills,['React']);
  assert.equal(unchanged.project.draft_revision,created.project.draft_revision);
  const updated = (await send(owner.agent,'put',draftPath,{
    ...draft,revision:created.project.draft_revision,skills:result.suggestion.skills.join(', '),
  }).expect(200)).body;
  assert.deepEqual(updated.brief.skills,['Node.js','PostgreSQL']);
  assert.equal(updated.brief.career_path,draft.careerPath);
  await send(owner.agent,'post',draftPath+'/publish',{revision:created.project.draft_revision}).expect(409);
  const published = (await send(owner.agent,'post',draftPath+'/publish',{revision:updated.project.draft_revision}).expect(200)).body;
  assert.equal(published.project.status,'ready');
  assert.equal(Number(published.brief.budget),321);
  assert.equal(aiInputs.length,1);
});

test('brief analysis rejects invalid input, falls back for provider failure and limits workspace requests',async()=>{
  const endpoint = '/company/projects/analyze-brief';
  const brief = { title:'Test brief', description:'Implement a search bar for the inventory app.' };
  try {
    await send(owner.agent,'post',endpoint,{...brief,description:''}).expect(400);
    aiMode = 'timeout';
    assert.deepEqual((await send(owner.agent,'post',endpoint,brief).expect(200)).body,{source:'unavailable',suggestion:null});
    aiMode = 'invalid';
    assert.equal((await send(owner.agent,'post',endpoint,brief).expect(200)).body.source,'unavailable');
    const rate = await send(owner.agent,'post',endpoint,brief).expect(429);
    assert.match(rate.body.error,/workspace/);
    aiMode = 'partially-invalid';
    const partial = (await send(outsider.agent,'post',endpoint,brief).expect(200)).body;
    assert.deepEqual(partial,{source:'ai',suggestion:{
      careerPath:'Backend Developer',difficulty:null,weeklyHours:null,skills:['Node.js'],functional:null,technical:null,
    }});
    aiMode = 'success';
    assert.equal((await send(outsider.agent,'post',endpoint,brief).expect(200)).body.source,'ai');
  } finally {
    aiMode = 'success';
  }
});

test('brief analysis recovers from Groq schema rejection and normalizes lists returned as text', async t => {
  const original = { key: process.env.GROQ_API_KEY, model: process.env.GROQ_PROJECT_MODEL };
  process.env.GROQ_API_KEY = 'release-test-only';
  process.env.GROQ_PROJECT_MODEL = 'openai/gpt-oss-20b';
  t.after(() => {
    if (original.key === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = original.key;
    if (original.model === undefined) delete process.env.GROQ_PROJECT_MODEL;
    else process.env.GROQ_PROJECT_MODEL = original.model;
  });
  const formats = [];
  const result = await analyzeProjectBrief({
    title: 'Support dashboard', description: 'Record tickets and assign them to agents.', functional: '',
  }, options => groqJson({
    ...options,
    fetchImpl: async (_url, requestOptions) => {
      const { response_format } = JSON.parse(requestOptions.body);
      formats.push(response_format.type);
      if (response_format.type === 'json_schema') {
        const choices = response_format.json_schema.schema.properties.functional.anyOf;
        assert.deepEqual(choices.map(choice => choice.type), ['array', 'string', 'null']);
        return Response.json({ error: { code: 'json_validate_failed' } }, { status: 400 });
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        careerPath: 'Full-Stack Developer', skills: 'React, Node.js\nPostgreSQL',
        functional: '1. Record tickets\n- Assign tickets to agents', technical: 'Provide an API for ticket updates.',
        weeklyHours: 100,
      }) } }] });
    },
  }));
  assert.deepEqual(formats, ['json_schema', 'json_object']);
  assert.deepEqual(result, { source: 'ai', suggestion: {
    careerPath: 'Full-Stack Developer', difficulty: null, weeklyHours: null,
    skills: ['React', 'Node.js', 'PostgreSQL'], functional: ['Record tickets', 'Assign tickets to agents'],
    technical: ['Provide an API for ticket updates.'],
  } });
});

test('hiring sends anonymous evidence and keeps rank and shortlisting independent of the model',async()=>{
  await fixture.pool.query(
    "UPDATE project_briefs SET skills=ARRAY['React'],career_path='Full-Stack Developer' WHERE project_id=$1",[project]);
  await fixture.pool.query('UPDATE company_projects SET weekly_hours=16 WHERE id=$1',[project]);
  const path = '/company/hiring/recommendations/'+project;
  const get = () => owner.agent.get('/api'+path).expect(200);
  const original = (await get()).body;
  assert.deepEqual(original.requirements,{careerPath:'Full-Stack Developer',skills:['React'],weeklyHours:16});
  await send(outsider.agent,'post',path+'/explain').expect(404);
  await send(developer.agent,'post',path+'/explain').expect(403);
  try {
    const result = (await send(owner.agent,'post',path+'/explain').expect(200)).body;
    assert.equal(result.source,'ai');
    assert.deepEqual(aiInputs.at(-1),[{candidate:0,facts:{companyDelivery:1,availability:true}}]);
    assert.deepEqual(result.items,[{
      id: match,
      evidence:['1 company project was evaluated as completed.','Profile lists 20 hours/week. The project requests 16.'],
      gaps:['Challenge evidence is missing for React.'],
    }]);
    aiMode = 'invalid';
    const fallback = (await send(owner.agent,'post',path+'/explain').expect(200)).body;
    assert.equal(fallback.source,'evidence');
    assert.deepEqual(fallback.items,result.items);
    aiMode = 'provider-limit';
    assert.deepEqual((await send(owner.agent,'post',path+'/explain').expect(200)).body,fallback);
    const recorded = aiInputs.length;
    await fixture.pool.query("UPDATE users SET account_status='suspended' WHERE id=$1",[developer.id]);
    assert.deepEqual((await send(owner.agent,'post',path+'/explain').expect(200)).body,{source:'evidence',items:[]});
    assert.equal(aiInputs.length,recorded);
    await send(owner.agent,'post',path+'/explain').expect(429);
  } finally {
    aiMode = 'success';
    await fixture.pool.query("UPDATE users SET account_status='active' WHERE id=$1",[developer.id]);
  }
  assert.deepEqual((await get()).body,original);
});

test('company shortlists a verified match and completes interviews, offers, notices, and hire',async()=>{
  await outsider.agent.get('/api/company/hiring/recommendations/'+project).expect(404);
  const suggestions=(await owner.agent.get('/api/company/hiring/recommendations/'+project).expect(200)).body.items;
  assert.equal(suggestions[0].developer_id,developer.id);
  const {item:candidate}=(await send(owner.agent,'post','/company/hiring/shortlist',{matchId:match}).expect(201)).body;
  await send(owner.agent,'post','/company/projects/'+project+'/hires',{developerId:developer.id,salary:1000}).expect(409);
  assert.equal((await send(owner.agent,'post','/company/hiring/shortlist',{matchId:match}).expect(201)).body.item.id,candidate.id);
  await send(developer.agent,'put','/inbox/preferences',{emailEnabled:true}).expect(200);
  const company='/company/hiring/'+candidate.id;
  const personal='/developer/hiring/'+candidate.id;
  const future=new Date(Date.now()+3600000).toISOString();
  const form={beginsAt:future,meeting:'Video meeting'};
  await send(outsider.agent,'post',company+'/interviews',form).expect(404);
  const {item:interview}=(await send(owner.agent,'post',company+'/interviews',form).expect(201)).body;
  const interviewPath='/interviews/'+interview.id;
  assert.equal(await hasAction(developer,'interview:'+interview.id),true);
  assert.equal(await hasAction(owner,'interview:'+interview.id),false);
  assert.equal(await hasAction(outsider,'interview:'+interview.id),false);
  await send(developer.agent,'put',personal+interviewPath,{action:'requestReschedule',version:1,reply:'Please choose another time.'}).expect(200);
  await send(owner.agent,'put',company+interviewPath,{action:'reschedule',version:1,...form}).expect(409);
  await send(owner.agent,'put',company+interviewPath,{action:'reschedule',version:2,...form}).expect(200);
  await send(developer.agent,'put',personal+interviewPath,{action:'confirm',version:3}).expect(200);
  await send(owner.agent,'put',company+interviewPath,{action:'complete',version:4}).expect(409);
  assert.equal(await hasAction(developer,'interview:'+interview.id),false);
  assert.equal(await hasAction(owner,'interview:'+interview.id),false);
  await fixture.pool.query("UPDATE hiring_interviews SET begins_at=NOW()-INTERVAL '1 minute' WHERE id=$1",[interview.id]);
  assert.equal(await hasAction(owner,'interview:'+interview.id),true);
  await send(owner.agent,'put',company+interviewPath,{action:'complete',version:4}).expect(200);
  assert.equal(await hasAction(owner,'interview:'+interview.id),false);
  assert.equal(await hasAction(owner,'offer-ready:'+candidate.id),true);
  const offer={position:'Engineer',salary:1000,currency:'JOD',expiresAt:future,terms:'Full time with review period.'};
  const {item:expired}=(await send(owner.agent,'post',company+'/offers',offer).expect(201)).body;
  await fixture.pool.query("UPDATE hiring_offers SET expires_at=NOW()-INTERVAL '1 minute' WHERE id=$1",[expired.id]);
  await send(developer.agent,'post',personal+'/offers/'+expired.id+'/reply',{action:'accepted'}).expect(409);
  const {item:live}=(await send(owner.agent,'post',company+'/offers',offer).expect(201)).body;
  await send(owner.agent,'post',company+'/hire',{offerId:live.id}).expect(409);
  assert.equal(await hasAction(developer,'offer:'+live.id),true);
  assert.equal(await hasAction(owner,'offer-ready:'+candidate.id),false);
  await send(developer.agent,'post',personal+'/offers/'+live.id+'/reply',{action:'accepted'}).expect(200);
  assert.equal(await hasAction(developer,'offer:'+live.id),false);
  assert.equal(await hasAction(owner,'offer:'+live.id),true);
  await send(owner.agent,'post',company+'/hire',{offerId:live.id}).expect(200);
  await send(owner.agent,'post',company+'/hire',{offerId:live.id}).expect(200);
  const inbox=(await developer.agent.get('/api/inbox').expect(200)).body.items;
  assert.ok(inbox.some(item=>item.message.includes('Hiring confirmed')));
  await send(outsider.agent,'post','/inbox/'+inbox[0].id+'/read').expect(404);
  await send(developer.agent,'post','/inbox/'+inbox[0].id+'/read').expect(204);
  const sent=[];
  await sendPendingWorkflowMail(fixture.pool,async message=>sent.push(message));
  assert.ok(sent.some(item=>item.to===developer.email));
  const beforeCount=sent.length;
  await sendPendingWorkflowMail(fixture.pool,async message=>sent.push(message));
  assert.equal(sent.length,beforeCount);
});

test('manual finance protects tenant source, freezes prices, exports records, and revokes access on reversal',async()=>{
  const payload={matchId:match,currency:'JOD'};
  await send(outsider.agent,'post','/company/finance/invoices',payload).expect(404);
  const {item:invoice}=(await send(owner.agent,'post','/company/finance/invoices',payload).expect(201)).body;
  assert.equal(Number(invoice.commission),250);
  assert.equal(Number(invoice.payout),750);
  const route='/company/finance/'+invoice.id;
  await owner.agent.get('/api'+route+'/source').expect(404);
  await owner.agent.get('/api/company/projects/'+project+'/evidence/'+archive).expect(404);
  await owner.agent.get('/api'+route+'/source/'+archive).expect(404);
  const action='/admin/finance/'+invoice.id+'/action';
  const receipt='/developer/finance/'+invoice.id+'/received';
  assert.equal(await hasAction(admin,'payout:'+invoice.id),true);
  assert.equal(await hasAction(developer,'payout:'+invoice.id),false);
  await send(developer.agent,'post',receipt).expect(409);
  await send(owner.agent,'post',action,{action:'confirm',reference:'receipt 0001'}).expect(403);
  await send(admin.agent,'post',action,{action:'confirm',reference:'receipt 0001'}).expect(200);
  await outsider.agent.get('/api'+route+'/source').expect(404);
  const source=(await owner.agent.get('/api'+route+'/source').expect(200)).body.items;
  assert.equal(source[0].repository_url,'https://example.test/private-source');
  await outsider.agent.get('/api'+route+'/source/'+archive).expect(404);
  await owner.agent.get('/api'+route+'/source/'+archive).expect('Content-Type',/application\/zip/).expect(200);
  assert.equal(await hasAction(developer,'payout:'+invoice.id),true);
  assert.equal(await hasAction(admin,'payout:'+invoice.id),false);
  await send(admin.agent,'post',action,{action:'payout',reference:'payout 0001'}).expect(409);
  await send(owner.agent,'post',receipt).expect(403);
  await send(developer.agent,'post',receipt).expect(204);
  await send(developer.agent,'post',receipt).expect(204);
  const {rows:[audit]}=await fixture.pool.query("SELECT count(*)::int AS count FROM platform_audit WHERE action='purchase.received' AND subject_id=$1",[invoice.id]);
  assert.equal(audit.count,1);
  assert.equal(await hasAction(developer,'payout:'+invoice.id),false);
  assert.equal(await hasAction(admin,'payout:'+invoice.id),true);
  await send(admin.agent,'post',action,{action:'payout',reference:'payout 0001'}).expect(200);
  assert.equal(await hasAction(admin,'payout:'+invoice.id),false);
  const earnings=(await developer.agent.get('/api/developer/finance').expect(200)).body.items;
  assert.equal(Number(earnings[0].payout),750);
  await send(admin.agent,'put','/admin/finance/subscriptions/'+owner.id,{plan:'growth',status:'active',validUntil:'2099-01-01'}).expect(200);
  assert.equal((await owner.agent.get('/api/company/finance').expect(200)).body.subscriptions[0].plan,'growth');
  const exported=await owner.agent.get('/api/company/finance/export.csv').expect(200);
  assert.match(exported.text,/receipt 0001/);
  await send(admin.agent,'post',action,{action:'reverse',reference:'reversal 0001'}).expect(200);
  await owner.agent.get('/api'+route+'/source/'+archive).expect(404);
  await owner.agent.get('/api'+route+'/source').expect(404);
});

test('a completed paid project can lead to an accepted hire instead of an invoice',async()=>{
  const {rows:[{id:paidProject}]}=await fixture.pool.query(
    "INSERT INTO company_projects(company_user_id,title,project_type,status,created_by) VALUES($1,'Paid project hire','paid','active',$1) RETURNING id",[owner.id]);
  await fixture.pool.query('INSERT INTO project_briefs(project_id,budget) VALUES($1,900)',[paidProject]);
  const {rows:[{id:matchId}]}=await fixture.pool.query(
    "INSERT INTO project_matches(project_id,developer_id,rank,total_score,status) VALUES($1,$2,1,90,'accepted') RETURNING id",[paidProject,developer.id]);
  const offer={matchId,position:'Backend Engineer',salary:1400,currency:'JOD',expiresAt:new Date(Date.now()+3600000).toISOString(),terms:'Full-time position.'};
  const endpoint='/company/hiring/paid-project-offers';
  const invoiceEndpoint='/company/finance/invoices';
  const invoiceData={matchId,currency:'JOD'};
  await send(owner.agent,'post',endpoint,offer).expect(404);
  const {rows:[{id:milestoneId}]}=await fixture.pool.query("INSERT INTO project_milestones(project_id,position,title) VALUES($1,1,'Implemented features') RETURNING id",[paidProject]);
  const {rows:[{id:submissionId}]}=await fixture.pool.query("INSERT INTO phase_submissions(match_id,milestone_id,summary) VALUES($1,$2,'Implementation') RETURNING id",[matchId,milestoneId]);
  const {rows:[{id:version}]}=await fixture.pool.query(
    "INSERT INTO project_submission_versions(submission_id,version,checked,summary,repository_url) VALUES($1,1,TRUE,'Implementation','https://github.com/example/demo') RETURNING id",[submissionId]);
  await fixture.pool.query(
    "INSERT INTO project_evaluations(match_id,reviewer_id,rubric_version,rubric,scores,feedback,submission_evidence,score,requirements_accuracy,on_time,outcome) VALUES($1,$2,1,'{}','{}','Completed',$3,92,92,TRUE,'completed')",
    [matchId,owner.id,JSON.stringify([{version_id:version}])]);
  await send(outsider.agent,'post',endpoint,offer).expect(404);
  await send(developer.agent,'post',endpoint,offer).expect(403);
  const issue = async () => (await send(owner.agent,'post',endpoint,offer).expect(201)).body.item;
  const first=await issue();
  assert.equal(first.replaces_project_purchase,true);
  const candidate=first.candidate_id;
  await send(owner.agent,'post',endpoint,offer).expect(409);
  await send(owner.agent,'post',invoiceEndpoint,invoiceData).expect(409);
  const personal='/developer/hiring/'+candidate+'/offers/';
  const reply=(item,action)=>send(developer.agent,'post',personal+item.id+'/reply',{action});
  const developerView=(await developer.agent.get('/api/developer/hiring').expect(200)).body;
  assert.equal(developerView.offers.find(item=>item.id===first.id).replaces_project_purchase,true);
  await reply(first,'rejected').expect(200);

  const {item:invoice}=(await send(owner.agent,'post',invoiceEndpoint,invoiceData).expect(201)).body;
  await send(owner.agent,'post',endpoint,offer).expect(409);
  await send(admin.agent,'post','/admin/finance/'+invoice.id+'/action',{action:'reverse',reference:'Cancelled before hiring.'}).expect(200);

  const expiring=await issue();
  await fixture.pool.query("UPDATE hiring_offers SET expires_at=NOW()-INTERVAL '1 minute' WHERE id=$1",[expiring.id]);
  await reply(expiring,'accepted').expect(409);
  const next=await issue();
  const hiring='/company/hiring/'+candidate+'/hire';
  await send(owner.agent,'post',hiring,{offerId:next.id}).expect(409);
  await reply(next,'accepted').expect(200);
  await send(owner.agent,'post',hiring,{offerId:next.id}).expect(200);
  await send(owner.agent,'post',invoiceEndpoint,invoiceData).expect(409);
  const finance=(await owner.agent.get('/api/company/finance').expect(200)).body;
  assert.equal(finance.eligible.find(item=>item.match_id===matchId).candidate_status,'hired');
  assert.equal(finance.items.filter(item=>item.project_id===paidProject&&item.status!=='reversed').length,0);
  await owner.agent.get('/api/company/finance/'+invoice.id+'/source').expect(404);
  const {rows:[hired]}=await fixture.pool.query('SELECT salary FROM project_hires WHERE project_id=$1 AND developer_id=$2',[paidProject,developer.id]);
  assert.equal(Number(hired.salary),offer.salary);
});

test('authorized dispute resolution, contact receipt retry, rubric versioning, and account restoration',async()=>{
  const data={matchId:match,reason:'Milestone review',evidence:'The first submission documents the agreed requirements.'};
  await send(outsider.agent,'post','/company/disputes',data).expect(404);
  const {item:dispute}=(await send(developer.agent,'post','/developer/disputes',data).expect(201)).body;
  await send(developer.agent,'post','/developer/disputes',data).expect(409);
  await send(admin.agent,'put','/admin/disputes/'+dispute.id,{status:'resolved',resolution:'Verified the original agreed requirements.'}).expect(200);
  await send(request(app),'post','/contact',{name:'Example Contact',email:'contact@release.example.test',subject:'Project help',
    message:'Please confirm the invoice number and review status.'}).expect(201);
  await sendPendingWorkflowMail(fixture.pool,async()=>{throw new Error('Temporary mail outage');});
  const failed=(await fixture.pool.query("SELECT attempts,sent_at FROM workflow_mail WHERE recipient='contact@release.example.test'")).rows[0];
  assert.equal(failed.attempts,1);
  assert.equal(failed.sent_at,null);
  await fixture.pool.query("UPDATE workflow_mail SET available_at=NOW() WHERE sent_at IS NULL");
  const messages=[];
  await sendPendingWorkflowMail(fixture.pool,async item=>messages.push(item));
  assert.ok(messages.some(item=>item.to==='contact@release.example.test'));
  const old=(await admin.agent.get('/api/admin/release/settings').expect(200)).body.settings;
  const changed={...old,commissionPercent:20,badgeInternalProjects:6,weights:{...old.weights,codeQuality:25,communication:10}};
  await send(admin.agent,'put','/admin/release/settings',changed).expect(200);
  await send(admin.agent,'put','/admin/release/settings',changed).expect(409);
  const rubric=(await owner.agent.get('/api/company/projects/'+project+'/rubric').expect(200)).body.rubric;
  assert.equal(rubric.version,2);
  assert.equal(rubric.criteria.find(item=>item.key==='codeQuality').weight,25);
  await owner.agent.get('/api/admin/release/reports').expect(403);
  const reports=(await admin.agent.get('/api/admin/release/reports').expect(200)).body;
  assert.equal(reports.contacts.length,1);
  assert.ok(reports.auditHistory.some(row=>row.action==='dispute.resolved'));
  const adminInbox=(await admin.agent.get('/api/inbox').expect(200)).body.items;
  assert.ok(adminInbox.some(item=>item.href==='/admin/disputes'));
  assert.ok(adminInbox.some(item=>item.href==='/admin/reports'));
  const account='/admin/release/accounts/'+developer.id+'/status';
  await send(admin.agent,'put',account,{status:'suspended',reason:'Testing authorised suspension.'}).expect(204);
  await developer.agent.get('/api/developer/hiring').expect(401);
  await send(admin.agent,'put',account,{status:'active',reason:'Testing session restoration.'}).expect(204);
  await developer.agent.get('/api/developer/hiring').expect(401);
  await send(developer.agent,'post','/auth/login',{email:developer.email,password,role:'developer'}).expect(200);
});
