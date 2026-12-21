import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { testDatabase } from './helpers/database.js';

const origin = 'http://localhost:3000';
const password = 'ProjectDeliveryTest2026!';
let fixture, app, owner, otherCompany, evaluator, developer, second, declined, fourth, expired, admin;
let projectId, matchId, secondMatchId, declinedMatchId, expiredMatchId, milestoneId, firstVersion, secondVersion, fileId;
const meetingDetails = () => ({ action:'request', beginsAt:new Date(Date.now()+60000).toISOString(), meetingUrl:'https://meet.example.test/review' });
const send = (agent, method, path, body = {}) => agent[method]('/api' + path).set('Origin', origin).send(body);
const project = () => '/company/projects/' + projectId;
const workspace = () => '/engagements/' + matchId;
const phase = () => workspace() + '/phases/' + milestoneId;
const review = () => project() + '/assignments/' + matchId;
const form = {
  draft:true, title:'Support dashboard', projectType:'paid', careerPath:'Full-Stack Developer',
  skills:'React, Node.js', description:'Build a working dashboard.', functional:'Track open tickets',
  technical:'Use an authenticated API', deliverables:'Dashboard with documentation', technologies:'React',
  budget:500, durationWeeks:3, deadline:'2099-12-01', weeklyHours:20,
};

before(async () => {
  fixture = await testDatabase();
  const schema = name => readFile(new URL('../database/' + name, import.meta.url), 'utf8');
  for (const name of [
    '003_developer_growth.sql',
    '008_company_marketplace.sql',
    '010_project_delivery_and_performance.sql',
    '011_matching_dossiers.sql',
    '012_project_matching_settings.sql',
    '013_cv_extraction_status.sql',
    '014_match_run_audit.sql',
    '016_release_workflows.sql',
    '019_project_code_reviews.sql',
    '019_project_code_reviews.sql',
  ]) {
    await fixture.db.exec(await schema(name));
  }
  await fixture.db.exec(await schema('010_project_delivery_and_performance.sql'));
  app = createApp({ pool:fixture.pool, config:{ webOrigins:[origin], authLimit:1000, sessionDays:7, secureCookies:false },
    sendMail:async()=>{}, logger:{ error(...args) { console.error(...args); } } });
  const hash = await hashPassword(password);
  async function makeUser(name, role, workspaceOwner, hours = 25) {
    const email = name + '@delivery.example.test';
    const { rows:[{ id }] } = await fixture.pool.query('INSERT INTO users(role,email,password_hash,first_name,email_verified_at) VALUES($1,$2,$3,$4,NOW()) RETURNING id', [role,email,hash,name]);
    if (role === 'developer') {
      await fixture.pool.query("INSERT INTO developer_profiles(user_id,career_path,skills,weekly_hours) VALUES($1,'Full-Stack Developer',ARRAY['React','Node.js'],$2)", [id,hours]);
      await fixture.pool.query("INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')", [id]);
    } else if (workspaceOwner) {
      await fixture.pool.query(`INSERT INTO company_team_members(company_id,member_user_id,name,email,team_role,status,joined_at)
        VALUES($1,$2,$3,$4,'Evaluator','active',NOW())`, [workspaceOwner,id,name,email]);
    } else if (role === 'company') {
      await fixture.pool.query(`INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title)
        VALUES($1,$2,'https://example.test','Technology','1-10','Amman','Owner','Owner')`, [id,name]);
    }
    const agent = request.agent(app);
    await send(agent,'post','/auth/login',{ email,password,role }).expect(200);
    return { id, agent };
  }
  owner = await makeUser('owner','company');
  otherCompany = await makeUser('othercompany','company');
  evaluator = await makeUser('reviewer','company',owner.id);
  developer = await makeUser('developer','developer');
  second = await makeUser('second','developer');
  declined = await makeUser('declined','developer');
  fourth = await makeUser('fourth','developer');
  expired = await makeUser('expired','developer',undefined,5);
  admin = await makeUser('admin','admin');
});

after(async () => { await fixture?.pool.end(); });

test('projects save and reload drafts, enforce workspace permissions, and require verification for publication', async () => {
  const disposable = (await send(owner.agent,'post','/company/projects',form).expect(201)).body.project.id;
  await send(owner.agent,'delete','/company/projects/' + disposable).expect(204);
  await owner.agent.get('/api/company/projects/' + disposable).expect(404);

  const created = (await send(owner.agent,'post','/company/projects',form).expect(201)).body;
  projectId = created.project.id;
  assert.equal(created.project.status,'draft');
  assert.equal(created.project.deadline,form.deadline);
  await otherCompany.agent.get('/api' + project()).expect(404);
  await send(evaluator.agent,'put',project(),{ ...form, revision:0 }).expect(403);
  await send(owner.agent,'post',project() + '/publish',{ revision:0 }).expect(403);

  const edited = (await send(owner.agent,'put',project(),{ ...form, title:'Updated support dashboard', revision:0 }).expect(200)).body;
  assert.equal(edited.brief.technical_requirements,form.technical);
  assert.equal(edited.brief.deliverables,form.deliverables);
  assert.equal(edited.project.draft_revision,1);
  milestoneId = edited.milestones[0].id;
  await send(owner.agent,'put',project(),{ ...form, revision:0 }).expect(409);

  await fixture.pool.query("INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')",[owner.id]);
  await send(owner.agent,'post',project() + '/match').expect(409);
  await send(owner.agent,'post',project() + '/publish',{ revision:1 }).expect(200);
  await send(owner.agent,'post',project() + '/publish',{ revision:1 }).expect(200);
  await send(owner.agent,'delete',project()).expect(409);
  assert.equal((await owner.agent.get('/api' + project()).expect(200)).body.project.status,'ready');
});

test('ranked invites track four candidates, preserve responses, and exclude declined and expired developers from delivery', async () => {
  const matches = (await send(owner.agent,'post',project() + '/match').expect(200)).body.matches;
  assert.equal(matches.length, 4);
  assert.ok(matches.every(match => match.reasons.length && match.weekly_hours >= form.weeklyHours));
  matchId = matches.find(match => match.developer_id === developer.id).id;
  secondMatchId = matches.find(match => match.developer_id === second.id).id;
  declinedMatchId = matches.find(match => match.developer_id === declined.id).id;

  const fourthMatchId = matches.find(match => match.developer_id === fourth.id).id;
  // Low-hours developer is not auto-matched; reuse the fourth-ranked slot for expiry invite tests.
  await fixture.pool.query(
    'UPDATE project_matches SET developer_id=$1, total_score=45 WHERE id=$2',
    [expired.id, fourthMatchId],
  );
  expiredMatchId = fourthMatchId;
  const ids = [matchId,secondMatchId,declinedMatchId,expiredMatchId];
  await send(otherCompany.agent,'post',project() + '/invites',{ assignmentIds:ids }).expect(403);
  await send(evaluator.agent,'post',project() + '/invites',{ assignmentIds:ids }).expect(403);
  await send(owner.agent,'post',project() + '/invites',{ assignmentIds:ids }).expect(200);
  await send(owner.agent,'post',project() + '/match').expect(409);
  await send(developer.agent,'post',workspace() + '/accept').expect(200);
  await send(developer.agent,'post',workspace() + '/accept').expect(200);
  await send(declined.agent,'post','/engagements/' + declinedMatchId + '/decline').expect(200);
  await fixture.pool.query("UPDATE project_matches SET expires_at=NOW()-INTERVAL '1 day' WHERE id=$1",[expiredMatchId]);
  await send(expired.agent,'post','/engagements/' + expiredMatchId + '/accept').expect(409);
  const overview = (await owner.agent.get('/api' + project()).expect(200)).body;
  assert.equal(overview.matches.find(row => row.id === expiredMatchId).status,'expired');
  const delivery = (await evaluator.agent.get('/api' + project() + '/delivery').expect(200)).body;
  assert.deepEqual(delivery.assignments.map(item => item.id),[matchId]);
});

test('milestone drafts stay private, evidence freezes with its version, and revisions preserve earlier submissions', async () => {
  const draft = { revision:0, checked:true, summary:'First reproducible demo and setup.', demoUrl:'https://example.test/demo', repositoryUrl:'https://github.com/example/private-repo/commit/123abc' };
  await second.agent.get('/api' + workspace()).expect(404);
  await send(declined.agent,'put','/engagements/' + declinedMatchId + '/phases/' + milestoneId,draft).expect(409);
  await send(evaluator.agent,'post',review() + '/code-review',{ ...meetingDetails(), revision:0 }).expect(409);
  await send(developer.agent,'post',phase(),{ summary:draft.summary }).expect(400);
  await send(developer.agent,'put',phase(),draft).expect(200);
  await send(developer.agent,'put',phase(),draft).expect(409);
  const upload = developer.agent.post('/api' + phase() + '/files').set('Origin',origin)
    .attach('file',Buffer.from('%PDF-1.7\nExample evidence\n%%EOF\n'),{filename:'evidence.pdf',contentType:'application/pdf'});
  fileId = (await upload.expect(201)).body.file.id;
  await owner.agent.get('/api' + project() + '/evidence/' + fileId).expect(404);

  firstVersion = (await send(developer.agent,'post',phase(),{ revision:1 }).expect(200)).body.version;
  assert.equal(firstVersion.version,1);
  await send(developer.agent,'put',phase(),{ ...draft, revision:2 }).expect(409);
  await owner.agent.get('/api' + project() + '/evidence/' + fileId).expect(200).expect('Content-Disposition', /attachment/);
  await owner.agent.get('/api' + project() + '/evidence/' + fileId + '?view=inline').expect(200).expect('Content-Type', /application\/pdf/);
  await second.agent.get('/api' + workspace() + '/files/' + fileId).expect(404);
  const companyView = (await evaluator.agent.get('/api' + project() + '/delivery').expect(200)).body;
  assert.equal(companyView.submissions[0].version,1);
  assert.equal(companyView.files[0].id,fileId);
  assert.ok(!JSON.stringify(companyView).includes('private-repo'));
  assert.equal(companyView.submissions[0].has_repository,true);
  await fixture.pool.query("UPDATE company_projects SET project_type='training' WHERE id=$1",[projectId]);
  try {
    const training = (await evaluator.agent.get('/api' + project() + '/delivery').expect(200)).body;
    assert.equal(training.submissions[0].repository_url,draft.repositoryUrl);
    assert.equal(training.versions[0].repository_url,draft.repositoryUrl);
  } finally {
    await fixture.pool.query("UPDATE company_projects SET project_type='paid' WHERE id=$1",[projectId]);
  }
  const scheduled = (await send(evaluator.agent,'post',review() + '/code-review',{ ...meetingDetails(), revision:0 }).expect(200)).body.review;
  assert.deepEqual(scheduled.submission_ids,[firstVersion.id]);
  assert.equal(scheduled.status,'requested');

  await send(evaluator.agent,'post',review() + '/feedback',{ milestoneId, version:1, feedback:'Please add setup documentation.', accept:false }).expect(200);
  const revised = (await developer.agent.get('/api' + workspace()).expect(200)).body.codeReview;
  assert.equal(revised.status,'superseded');
  await send(developer.agent,'post',workspace() + '/code-review',{ action:'confirm',revision:scheduled.revision }).expect(409);
  await send(developer.agent,'put',phase(),{ ...draft, revision:2, summary:'Updated the setup documentation and demo.' }).expect(200);
  secondVersion = (await send(developer.agent,'post',phase(),{ revision:3 }).expect(200)).body.version;
  assert.equal(secondVersion.version,2);
  assert.equal((await fixture.pool.query('SELECT summary FROM project_submission_versions WHERE id=$1',[firstVersion.id])).rows[0].summary,draft.summary);
  await send(evaluator.agent,'post',review() + '/feedback',{ milestoneId, version:1, feedback:'Stale review.', accept:true }).expect(409);
});

test('final evaluations bind to the latest evidence and update only the assigned developer performance', async () => {
  const rubric = (await evaluator.agent.get('/api' + project() + '/rubric').expect(200)).body.rubric;
  const scores = Object.fromEntries(rubric.criteria.map(criterion => [criterion.key,4]));
  const body = { rubricVersion:rubric.version, scores, feedback:'Requirements verified and delivered.', outcome:'completed', submissionIds:[secondVersion.id] };
  await send(evaluator.agent,'post',review() + '/evaluation',{ ...body, submissionIds:[firstVersion.id] }).expect(409);
  await send(evaluator.agent,'post',review() + '/evaluation',body).expect(409);
  const before = (await developer.agent.get('/api' + workspace()).expect(200)).body.codeReview;
  await send(otherCompany.agent,'post',review() + '/code-review',{ ...meetingDetails(), revision:before.revision }).expect(404);
  const requested = (await send(evaluator.agent,'post',review() + '/code-review',{ ...meetingDetails(), revision:before.revision }).expect(200)).body.review;
  assert.deepEqual(requested.submission_ids,[secondVersion.id]);
  await send(second.agent,'post',workspace() + '/code-review',{ action:'confirm',revision:requested.revision }).expect(404);
  const reply = (await send(developer.agent,'post',workspace() + '/code-review',{ action:'reschedule',revision:requested.revision }).expect(200)).body.review;
  assert.equal(reply.status,'reschedule-requested');
  const newTime = (await send(evaluator.agent,'post',review() + '/code-review',{ ...meetingDetails(), revision:reply.revision }).expect(200)).body.review;
  const confirmed = (await send(developer.agent,'post',workspace() + '/code-review',{ action:'confirm',revision:newTime.revision }).expect(200)).body.review;
  assert.equal(confirmed.status,'confirmed');
  await send(evaluator.agent,'post',review() + '/code-review',{ action:'complete',revision:confirmed.revision }).expect(409);
  await fixture.pool.query("UPDATE project_code_reviews SET begins_at=NOW()-INTERVAL '1 minute' WHERE match_id=$1",[matchId]);
  const completed = (await send(evaluator.agent,'post',review() + '/code-review',{ action:'complete',revision:confirmed.revision }).expect(200)).body.review;
  assert.equal(completed.status,'completed');
  const notices = (await developer.agent.get('/api/inbox').expect(200)).body.items;
  assert.ok(notices.some(item => item.message.includes('Final code review requested')));
  const first = (await send(evaluator.agent,'post',review() + '/evaluation',body).expect(200)).body.evaluation;
  assert.equal(Number(first.score),80);
  assert.equal(first.on_time,true);
  await send(evaluator.agent,'post',review() + '/evaluation',body).expect(200);
  await send(evaluator.agent,'post',review() + '/evaluation',{ ...body, outcome:'not-completed' }).expect(409);
  await send(evaluator.agent,'post',review() + '/feedback',{ milestoneId, version:2, feedback:'Cannot revise a final review.' }).expect(409);
  const scorecard = (await developer.agent.get('/api/developer/performance').expect(200)).body;
  assert.equal(scorecard.metrics.reviewed,1);
  assert.equal(scorecard.metrics.reliability,100);
  assert.equal(scorecard.metrics.requirementsAccuracy,80);
  assert.equal((await second.agent.get('/api/developer/performance').expect(200)).body.metrics.reviewed,0);
  assert.equal((await developer.agent.get('/api' + workspace()).expect(200)).body.evaluation.outcome,'completed');

  const award = { action:'award', evaluationId:matchId, reason:'Reviewed confirmed delivery evidence.' };
  await send(owner.agent,'post','/admin/performance/' + developer.id + '/badge',award).expect(403);
  await send(admin.agent,'post','/admin/performance/' + second.id + '/badge',award).expect(400);
  await send(admin.agent,'post','/admin/performance/' + developer.id + '/badge',award).expect(400);
  const path = ['Full-Stack Developer'];
  const { rows: [skill] } = await fixture.pool.query(
    "INSERT INTO growth_skills(slug,name,career_paths,status) VALUES('verified-react','React',$1,'published') RETURNING id", [path],
  );
  async function complete(kind, slug, score, skillId = null) {
    const { rows: [activity] } = await fixture.pool.query(
      'INSERT INTO growth_activities(slug,kind,skill_id,published_version) VALUES($1,$2,$3,1) RETURNING id', [slug, kind, skillId],
    );
    await fixture.pool.query(
      "INSERT INTO growth_activity_versions(activity_id,version,title,career_paths,status) VALUES($1,1,$2,$3,'published')", [activity.id, slug, path],
    );
    const { rows: [attempt] } = await fixture.pool.query(
      "INSERT INTO growth_attempts(user_id,activity_id,version,status,score) VALUES($1,$2,1,'passed',$3) RETURNING id",
      [developer.id, activity.id, score],
    );
    await fixture.pool.query('INSERT INTO growth_completions(user_id,activity_id,attempt_id) VALUES($1,$2,$3)',
      [developer.id, activity.id, attempt.id]);
  }
  await complete('assessment','verified-placement',80);
  await complete('challenge','verified-react-challenge',100,skill.id);
  for (let index = 0; index < 4; index++) await complete('project','verified-project-' + index,90);
  const secondProject = (await send(owner.agent,'post','/company/projects',{ ...form, title:'Second evaluated project' }).expect(201)).body.project.id;
  const { rows: [secondEvidence] } = await fixture.pool.query(
    "INSERT INTO project_matches(project_id,developer_id,rank,total_score,status) VALUES($1,$2,1,85,'accepted') RETURNING id",
    [secondProject, developer.id],
  );
  await fixture.pool.query(
    "INSERT INTO project_evaluations(match_id,reviewer_id,rubric_version,rubric,scores,feedback,submission_evidence,score,requirements_accuracy,on_time,outcome) VALUES($1,$2,1,'{}','{}','Reviewed work','[]',90,90,true,'completed')",
    [secondEvidence.id, owner.id],
  );
  await send(admin.agent,'post','/admin/performance/' + developer.id + '/badge',award).expect(400);
  await complete('project','verified-project-fifth',90);
  const earned = (await developer.agent.get('/api/developer/performance').expect(200)).body;
  assert.equal(earned.badgeEligibility.eligible,true);
  assert.equal(earned.metrics.placementLevel,3);
  assert.ok(earned.metrics.overallScore > earned.metrics.placementScore);
  assert.equal((await send(admin.agent,'post','/admin/performance/' + developer.id + '/badge',award).expect(200)).body.badge.action,'award');
  await send(admin.agent,'post','/admin/performance/' + developer.id + '/badge',award).expect(409);
  assert.equal((await developer.agent.get('/api/developer/performance').expect(200)).body.badge.action,'award');
  const revoked = (await send(admin.agent,'post','/admin/performance/' + developer.id + '/badge',{ action:'revoke', reason:'Evidence was withdrawn.' }).expect(200)).body;
  assert.equal(revoked.badge,null);
  assert.deepEqual(revoked.badgeHistory.map(item => item.action),['revoke','award']);
});
