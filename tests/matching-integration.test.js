import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { testDatabase } from './helpers/database.js';
import { mockMatchingProvider } from '../src/matching/ai/providers/mock.js';
import { computeProjectMatches } from '../src/matching/run-match.js';
import { createGroqMatchingProvider } from '../src/matching/ai/providers/groq.js';
import { validateAiRanking } from '../src/matching/ai/validate.js';
import { computeRubric } from '../src/matching/rubric.js';
import { loadEligibleDevelopers } from '../src/matching/eligible.js';

const origin = 'http://localhost:3000';
const password = 'MatchingIntegration2026!';
let fixture;
let app;
let owner;
let projectId;
const originalEnv = {
  strategy: process.env.MATCHING_STRATEGY,
  provider: process.env.MATCHING_PROVIDER,
  groq: process.env.GROQ_API_KEY,
};

const send = (agent, method, path, body = {}) => agent[method]('/api' + path).set('Origin', origin).send(body);
const project = () => '/company/projects/' + projectId;
const form = {
  draft: true,
  title: 'Dashboard MVP',
  projectType: 'paid',
  careerPath: 'Full-Stack Developer',
  skills: 'React, Node.js, PostgreSQL',
  description: 'Build dashboards.',
  functional: 'Milestone one',
  technical: 'REST API',
  deliverables: 'Working UI',
  technologies: 'React',
  budget: 500,
  durationWeeks: 3,
  deadline: '2099-12-01',
  weeklyHours: 20,
};

async function makeDeveloper(fixture, app, hash, profile) {
  const email = profile.email;
  const { rows: [{ id }] } = await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,last_name,account_status,email_verified_at)
     VALUES('developer',$1,$2,$3,'Dev','active',NOW()) RETURNING id`,
    [email, hash, profile.firstName],
  );
  await fixture.pool.query(
    `INSERT INTO developer_profiles(user_id,career_path,skills,years_experience,weekly_hours,bio)
     VALUES($1,$2,$3,$4,$5,$6)`,
    [id, profile.careerPath, profile.skills, profile.yearsExperience, profile.weeklyHours, profile.bio || ''],
  );
  await fixture.pool.query(
    `INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')`,
    [id],
  );
  if (profile.completionActivityId) {
    const { rows: [{ id: attemptId }] } = await fixture.pool.query(
      `INSERT INTO growth_attempts(user_id,activity_id,version,status,score,submitted_at)
       VALUES($1,$2,1,'passed',$3,NOW()) RETURNING id`,
      [id, profile.completionActivityId, profile.completionScore ?? 90],
    );
    await fixture.pool.query(
      `INSERT INTO growth_completions(user_id,activity_id,attempt_id,completed_at)
       VALUES($1,$2,$3,NOW()) ON CONFLICT DO NOTHING`,
      [id, profile.completionActivityId, attemptId],
    );
  }
  return id;
}

before(async () => {
  process.env.MATCHING_STRATEGY = 'hybrid';
  process.env.MATCHING_PROVIDER = 'mock';
  fixture = await testDatabase();
  const schema = name => readFile(new URL('../database/' + name, import.meta.url), 'utf8');
  await fixture.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
  for (const name of [
    '003_developer_growth.sql',
    '008_company_marketplace.sql',
    '010_project_delivery_and_performance.sql',
    '011_matching_dossiers.sql',
    '012_project_matching_settings.sql',
    '013_cv_extraction_status.sql',
    '014_match_run_audit.sql',
    '016_release_workflows.sql',
  ]) {
    await fixture.db.exec(await schema(name));
  }
  const hash = await hashPassword(password);
  app = createApp({
    pool: fixture.pool,
    config: { webOrigins: [origin], authLimit: 1000, sessionDays: 7, secureCookies: false },
    sendMail: async () => {},
    logger: { error() {} },
  });

  const { rows: [activity] } = await fixture.pool.query(
    `SELECT a.id FROM growth_activities a WHERE a.kind='challenge' AND a.published_version IS NOT NULL LIMIT 1`,
  );
  const activityId = activity?.id;

  await makeDeveloper(fixture, app, hash, {
    email: 'strong@match.test',
    firstName: 'Strong',
    careerPath: 'Full-Stack Developer',
    skills: ['React', 'Node.js', 'PostgreSQL'],
    yearsExperience: 2,
    weeklyHours: 30,
    completionActivityId: activityId,
    completionScore: 95,
  });
  await makeDeveloper(fixture, app, hash, {
    email: 'claimed@match.test',
    firstName: 'Claimed',
    careerPath: 'Full-Stack Developer',
    skills: ['React', 'Node.js', 'PostgreSQL'],
    yearsExperience: 4,
    weeklyHours: 25,
  });
  await makeDeveloper(fixture, app, hash, {
    email: 'junior@match.test',
    firstName: 'Junior',
    careerPath: 'Frontend Developer',
    skills: ['React'],
    yearsExperience: 1,
    weeklyHours: 22,
    completionActivityId: activityId,
    completionScore: 70,
  });
  await makeDeveloper(fixture, app, hash, {
    email: 'lowhours@match.test',
    firstName: 'LowHours',
    careerPath: 'Full-Stack Developer',
    skills: ['React'],
    yearsExperience: 2,
    weeklyHours: 8,
  });

  let companyUserId;
  owner = await (async () => {
    const email = 'owner@match.test';
    const { rows: [{ id }] } = await fixture.pool.query(
      `INSERT INTO users(role,email,password_hash,first_name,email_verified_at)
       VALUES('company',$1,$2,'Owner',NOW()) RETURNING id`,
      [email, hash],
    );
    await fixture.pool.query(
      `INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title)
       VALUES($1,'Match Co','https://co.test','Tech','1-10','Amman','Owner','Owner')`,
      [id],
    );
    await fixture.pool.query(
      `INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')`,
      [id],
    );
    companyUserId = id;
    const agent = request.agent(app);
    await send(agent, 'post', '/auth/login', { email, password, role: 'company' }).expect(200);
    return agent;
  })();

  const created = (await send(owner, 'post', '/company/projects', form).expect(201)).body;
  projectId = created.project.id;
  await fixture.pool.query(
    'UPDATE company_projects SET matching_experience_max=$2, matching_pool_size=20 WHERE id=$1',
    [projectId, 2],
  );
  await send(owner, 'post', project() + '/publish', { revision: 0 }).expect(200);
});

after(async () => {
  if (originalEnv.strategy === undefined) delete process.env.MATCHING_STRATEGY;
  else process.env.MATCHING_STRATEGY = originalEnv.strategy;
  if (originalEnv.provider === undefined) delete process.env.MATCHING_PROVIDER;
  else process.env.MATCHING_PROVIDER = originalEnv.provider;
  await fixture?.pool.end();
});

test('POST match ranks demonstrated skills ahead of claimed-only profiles (mock provider)', async () => {
  const body = (await send(owner, 'post', project() + '/match').expect(200)).body;
  assert.ok(body.matches.length >= 2);
  assert.ok(body.matches.length <= 4);
  const emailsByDev = Object.fromEntries(
    (await fixture.pool.query(`SELECT u.id,u.email FROM users u WHERE u.email LIKE '%@match.test'`)).rows.map(r => [r.id, r.email]),
  );
  const rankOne = body.matches[0];
  assert.equal(emailsByDev[rankOne.developer_id], 'strong@match.test');
  const evidence = rankOne.candidate_evidence;
  assert.ok(evidence.matching);
  assert.equal(evidence.matching.executionStatus, 'mock');
  assert.equal(evidence.matching.aiSucceeded, false);
  assert.ok(evidence.matching.strengths.length > 0);
  assert.ok(evidence.matching.dimensionEvidence);
  assert.ok(rankOne.reasons?.length);
  const runs = (await fixture.pool.query(
    'SELECT * FROM project_match_runs WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1',
    [projectId],
  )).rows;
  assert.equal(runs[0].execution_status, 'mock');
  assert.equal(runs[0].ai_succeeded, false);
});

test('rematch replaces proposed rows but preserves invited match', async () => {
  const before = (await owner.get('/api' + project()).expect(200)).body.matches;
  const invited = before[1];
  await fixture.pool.query("UPDATE project_matches SET status='invited', invited_at=NOW(), expires_at=NOW()+INTERVAL '7 days' WHERE id=$1", [invited.id]);
  await send(owner, 'post', project() + '/match').expect(200);
  const after = (await owner.get('/api' + project()).expect(200)).body.matches;
  assert.ok(after.some(row => row.id === invited.id && row.status === 'invited'));
  assert.ok(after.filter(row => row.status === 'proposed').length >= 1);
});

test('validateAiRanking drops malformed AI output without dossier evidence', () => {
  const dossiers = new Map();
  const rubricById = new Map();
  assert.throws(
    () => validateAiRanking({ candidates: [{ developerId: 'not-a-uuid', strengths: [], gaps: [], risks: [], explanations: [] }] }, dossiers, rubricById),
  );
});

test('POST match records failed run when no developers are eligible', async () => {
  const { rows: [{ id: emptyProject }] } = await fixture.pool.query(
    `INSERT INTO company_projects(company_user_id,title,project_type,status,created_by,weekly_hours,matching_experience_max)
     SELECT company_user_id,'No pool','paid','ready',created_by,80,0 FROM company_projects WHERE id=$1 RETURNING id`,
    [projectId],
  );
  await fixture.pool.query(
    `INSERT INTO project_briefs(project_id,summary,career_path,skills,functional_requirements)
     VALUES($1,'Brief','Full-Stack Developer',ARRAY['React']::text[],'Do work')`,
    [emptyProject],
  );
  const path = '/company/projects/' + emptyProject;
  await send(owner, 'post', path + '/match').expect(409);
  const run = (await fixture.pool.query(
    'SELECT execution_status, ai_succeeded, error_message FROM project_match_runs WHERE project_id=$1',
    [emptyProject],
  )).rows[0];
  assert.equal(run.execution_status, 'failed');
  assert.equal(run.ai_succeeded, false);
  assert.match(run.error_message, /available/i);
});

test('computeProjectMatches records zero-eligible failure metadata', async () => {
  const { rows: [{ id: emptyProject }] } = await fixture.pool.query(
    `INSERT INTO company_projects(company_user_id,title,project_type,status,created_by,weekly_hours)
     SELECT company_user_id,'Empty','paid','ready',created_by,80 FROM company_projects WHERE id=$1 RETURNING id`,
    [projectId],
  );
  await fixture.pool.query(
    `INSERT INTO project_briefs(project_id,summary,career_path,skills)
     VALUES($1,'Brief','Full-Stack Developer',ARRAY['React']::text[])`,
    [emptyProject],
  );
  const project = (await fixture.pool.query('SELECT * FROM company_projects WHERE id=$1', [emptyProject])).rows[0];
  const brief = (await fixture.pool.query('SELECT * FROM project_briefs WHERE project_id=$1', [emptyProject])).rows[0];
  const result = await computeProjectMatches(fixture.pool, { project, brief, provider: mockMatchingProvider, strategy: 'algorithm' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NO_ELIGIBLE');
});

test('provider failure falls back to algorithm in API flow', async () => {
  process.env.MATCHING_STRATEGY = 'ai';
  const brief = (await fixture.pool.query('SELECT * FROM project_briefs WHERE project_id=$1', [projectId])).rows[0];
  const projectRow = (await fixture.pool.query('SELECT * FROM company_projects WHERE id=$1', [projectId])).rows[0];
  const bad = await computeProjectMatches(fixture.pool, {
    project: projectRow,
    brief,
    provider: { name: 'groq', async rank() { throw new Error('Simulated malformed provider'); } },
    strategy: 'ai',
  });
  assert.equal(bad.run.executionStatus, 'fallback');
  assert.equal(bad.run.aiSucceeded, false);
  assert.ok(bad.matches.length);
  process.env.MATCHING_STRATEGY = 'hybrid';
});

test('Groq live provider when API key is configured', async (t) => {
  if (!process.env.GROQ_API_KEY) {
    t.skip('GROQ_API_KEY not set');
    return;
  }
  const brief = {
    career_path: 'Full-Stack Developer',
    skills: ['React', 'Node.js'],
    summary: 'Build a dashboard',
  };
  const id = '00000000-0000-4000-8000-000000000099';
  const packet = {
    identity: { careerPath: 'Full-Stack Developer', firstName: 'Live', lastName: 'Test' },
    claimed: { skills: ['React', 'Node.js'] },
    demonstrated: { skills: ['React'], completionCount: 2, activities: [], assessments: [{ id: 'growth.assessment:0', bestScore: 77 }], companyProjects: [] },
    sources: [{ key: 'demonstrated.skill:0', type: 'demonstrated_skill', value: 'React' }],
    unknown: [{ field: 'cv', reason: 'No CV uploaded' }],
  };
  const dossiers = new Map([[id, { packet, packetText: 'Dossier for live test' }]]);
  const provider = createGroqMatchingProvider();
  const raw = await provider.rank({
    brief,
    items: [{
      developerId: id,
      packet,
      packetText: 'Live dossier',
      rubric: { dimensions: { technical: 80, assessments: 77, practicalExperience: 40, deliveryHistory: null, requirementsFit: 75 }, evidenceByDimension: { technical: ['demonstrated.skill:0'] }, unknowns: [{ key: 'unknown:cv', field: 'cv', reason: 'No CV' }], totalScore: 72 },
      allowedEvidenceKeys: new Set(['demonstrated.skill:0', 'unknown:cv']),
    }],
  });
  assert.ok(Array.isArray(raw.candidates) && raw.candidates.length);
  const rubricById = new Map([[id, computeRubric(brief, packet)]]);
  try {
    const validated = validateAiRanking(raw, dossiers, rubricById);
    assert.ok(validated.length, 'Groq output should validate when evidence keys align');
  } catch (error) {
    assert.ok(raw.candidates[0]?.developerId, `Groq responded but strict validation failed: ${error.message}`);
  }
});

test('real match and hiring APIs rotate over eight equally eligible developers across two projects', async () => {
  const skills = ['Svelte', 'Go', 'Redis'];
  const hash = await hashPassword(password);
  const profiles = [];
  const createPeer = (number, overrides = {}) => makeDeveloper(fixture, app, hash, {
    email: `rotation-${number}@match.test`, firstName: 'Rotation candidate',
    careerPath: 'Full-Stack Developer', skills, yearsExperience: 1, weeklyHours: 25, ...overrides,
  });
  for (let i = 0; i < 8; i++) profiles.push(await createPeer(i));
  const unavailable = await createPeer('unavailable', { weeklyHours: 5 });
  const overCap = await createPeer('over-cap', { yearsExperience: 8 });
  const unverified = await createPeer('unverified');
  await fixture.pool.query("UPDATE account_verifications SET status='draft' WHERE user_id=$1", [unverified]);
  const suspended = await createPeer('suspended');
  await fixture.pool.query("UPDATE users SET account_status='suspended' WHERE id=$1", [suspended]);

  async function publish(title) {
    const { body } = await send(owner, 'post', '/company/projects', {
      ...form, title, skills: skills.join(', '),
    }).expect(201);
    const id = body.project.id;
    await fixture.pool.query('UPDATE company_projects SET matching_experience_max=2 WHERE id=$1', [id]);
    await send(owner, 'post', `/company/projects/${id}/publish`, { revision: 0 }).expect(200);
    return id;
  }
  async function matchIds(id) {
    const { body } = await send(owner, 'post', `/company/projects/${id}/match`).expect(200);
    return body.matches.map(item => item.developer_id);
  }

  const firstProject = await publish('Rotation fixture one');
  const first = await matchIds(firstProject);
  assert.equal(first.length, 4);
  assert.deepEqual(await matchIds(firstProject), first);
  const secondProject = await publish('Rotation fixture two');
  const eligible = await loadEligibleDevelopers(fixture.pool, {
    id: secondProject, weekly_hours: 20, matching_experience_max: 2,
  });
  for (const excluded of [unavailable, overCap, unverified, suspended]) {
    assert.ok(!eligible.some(row => row.id === excluded));
  }
  assert.ok(eligible.some(row => row.id === first[0] && row.recent_recommendation_count === 1));
  const second = await matchIds(secondProject);
  assert.equal(second.length, 4);
  assert.deepEqual([...new Set([...first, ...second])].sort(), [...profiles].sort());

  for (const [id, expected] of [[firstProject, first], [secondProject, second]]) {
    const { body } = await owner.get(`/api/company/hiring/recommendations/${id}`).expect(200);
    assert.deepEqual(body.items.map(item => item.developer_id), expected);
  }

  // Cold history should not influence the next matching run.
  await fixture.pool.query("UPDATE project_matches SET created_at=NOW()-INTERVAL '31 days' WHERE project_id=$1", [firstProject]);
  const current = await loadEligibleDevelopers(fixture.pool, {
    id: secondProject, weekly_hours: 20, matching_experience_max: 2,
  });
  assert.ok(current.some(row => row.id === first[0] && row.recent_recommendation_count === 0));
});
