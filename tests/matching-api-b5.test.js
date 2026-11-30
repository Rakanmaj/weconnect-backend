import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { testDatabase } from './helpers/database.js';
import { formatMatchRunRow } from '../src/matching/last-run.js';
import { normalizeCandidateEvidence } from '../src/matching/api/normalize-match.js';
import { preprocessAiRankingResponse } from '../src/matching/ai/preprocess.js';
import { validateAiRanking } from '../src/matching/ai/validate.js';
import { computeRubric } from '../src/matching/rubric.js';

const origin = 'http://localhost:3000';
const password = 'B5ApiTest2026!';

let fixture;
let app;
let owner;
let projectId;

const send = (agent, method, path, body = {}) => agent[method]('/api' + path).set('Origin', origin).send(body);

before(async () => {
  process.env.MATCHING_STRATEGY = 'hybrid';
  process.env.MATCHING_PROVIDER = 'mock';
  fixture = await testDatabase();
  const schema = name => readFile(new URL(`../database/${name}`, import.meta.url), 'utf8');
  await fixture.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
  for (const name of [
    '003_developer_growth.sql',
    '008_company_marketplace.sql',
    '010_project_delivery_and_performance.sql',
    '011_matching_dossiers.sql',
    '012_project_matching_settings.sql',
    '013_cv_extraction_status.sql',
    '014_match_run_audit.sql',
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

  const { rows: [{ id: companyId }] } = await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,email_verified_at)
     VALUES('company','b5@example.test',$1,'Owner',NOW()) RETURNING id`,
    [hash],
  );
  await fixture.pool.query(
    `INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title)
     VALUES($1,'B5 Co','https://b5.test','Tech','1-10','Amman','O','T')`,
    [companyId],
  );
  await fixture.pool.query(
    `INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')`,
    [companyId],
  );
  owner = request.agent(app);
  await send(owner, 'post', '/auth/login', { email: 'b5@example.test', password, role: 'company' }).expect(200);

  for (const profile of [
    { email: 'd1@b5.test', skills: ['React', 'Node.js'], hours: 25 },
    { email: 'd2@b5.test', skills: ['React'], hours: 30 },
    { email: 'd3@b5.test', skills: ['Vue'], hours: 22 },
  ]) {
    const { rows: [{ id }] } = await fixture.pool.query(
      `INSERT INTO users(role,email,password_hash,first_name,account_status,email_verified_at)
       VALUES('developer',$1,$2,$3,'active',NOW()) RETURNING id`,
      [profile.email, hash, profile.email],
    );
    await fixture.pool.query(
      `INSERT INTO developer_profiles(user_id,career_path,skills,weekly_hours,years_experience)
       VALUES($1,'Full-Stack Developer',$2,$3,2)`,
      [id, profile.skills, profile.hours],
    );
    await fixture.pool.query(`INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')`, [id]);
  }

  const form = {
    draft: true,
    title: 'B5 project',
    projectType: 'paid',
    careerPath: 'Full-Stack Developer',
    skills: 'React, Node.js',
    description: 'Build APIs',
    functional: 'Slice one',
    technical: 'REST',
    deliverables: 'API',
    technologies: 'React',
    budget: 100,
    durationWeeks: 2,
    deadline: '2099-06-01',
    weeklyHours: 20,
  };
  projectId = (await send(owner, 'post', '/company/projects', form).expect(201)).body.project.id;
  await send(owner, 'post', `/company/projects/${projectId}/publish`, { revision: 0 }).expect(200);
  await send(owner, 'post', `/company/projects/${projectId}/match`).expect(200);
});

after(async () => {
  await fixture?.pool.end();
});

test('GET project exposes lastMatchRun with execution metadata', async () => {
  const body = (await owner.get(`/api/company/projects/${projectId}`).expect(200)).body;
  assert.ok(body.lastMatchRun);
  assert.equal(body.lastMatchRun.executionStatus, 'mock');
  assert.equal(body.lastMatchRun.aiSucceeded, false);
  assert.equal(body.lastMatchRun.strategyRequested, 'hybrid');
  assert.equal(body.lastMatchRun.strategyApplied, 'algorithm');
  assert.equal(body.lastMatchRun.provider, 'mock');
  assert.ok(body.lastMatchRun.poolEligible >= 3);
  assert.ok(body.lastMatchRun.finishedAt);
  assert.equal(body.lastMatchRun.errorMessage, '');
});

test('GET project returns complete candidate_evidence.matching for each match', async () => {
  const { matches } = (await owner.get(`/api/company/projects/${projectId}`).expect(200)).body;
  assert.ok(matches.length);
  for (const match of matches) {
    const m = match.candidate_evidence.matching;
    assert.ok(m);
    assert.ok('dimensions' in m);
    assert.ok('rubricDimensions' in m);
    assert.ok('dimensionEvidence' in m);
    assert.ok(Array.isArray(m.strengths));
    assert.ok(Array.isArray(m.gaps));
    assert.ok(Array.isArray(m.unknowns));
    assert.ok('executionStatus' in m);
    assert.equal(m.aiSucceeded, false);
    assert.equal(m.executionStatus, 'mock');
    assert.ok(match.placementScore === undefined || match.candidate_evidence.placementScore !== undefined);
  }
});

test('formatMatchRunRow surfaces failed run fields', () => {
  const row = formatMatchRunRow({
    id: '00000000-0000-4000-8000-000000000001',
    strategy_requested: 'hybrid',
    strategy_applied: 'algorithm',
    provider: 'groq',
    model: 'test-model',
    execution_status: 'fallback',
    ai_succeeded: false,
    fallback_reason: 'Timeout',
    pool_eligible: 5,
    pool_shortlisted: 5,
    duration_ms: 1200,
    rubric_version: 1,
    created_at: new Date('2026-01-01T00:00:00Z'),
    finished_at: new Date('2026-01-01T00:00:01Z'),
    error_message: '',
  });
  assert.equal(row.executionStatus, 'fallback');
  assert.equal(row.aiSucceeded, false);
  assert.equal(row.durationMs, 1200);
});

test('normalizeCandidateEvidence preserves legacy-only rows', () => {
  const normalized = normalizeCandidateEvidence({
    weeklyHours: 20,
    placementScore: 80,
    completions: 2,
    practiceSkills: ['React'],
  });
  assert.equal(normalized.matching.executionStatus, 'legacy');
  assert.equal(normalized.matching.aiSucceeded, false);
  assert.equal(normalized.weeklyHours, 20);
  assert.deepEqual(normalized.practiceSkills, ['React']);
});

test('preprocess accepts snake_case provider payloads before Zod validation', () => {
  const id = '00000000-0000-4000-8000-0000000000aa';
  const packet = {
    identity: { careerPath: 'Full-Stack Developer' },
    claimed: { skills: ['React'] },
    demonstrated: { skills: ['React'], completionCount: 1, activities: [], assessments: [], companyProjects: [] },
    sources: [{ key: 'demonstrated.skill:0' }],
    unknown: [],
  };
  const brief = { career_path: 'Full-Stack Developer', skills: ['React'] };
  const raw = {
    candidates: [{
      developer_id: id,
      strengths: [{ text: 'React demonstrated', evidence_keys: ['demonstrated.skill:0'] }],
      gaps: [],
      risks: [],
      explanations: [{ text: 'Good rubric overlap', evidence_keys: ['demonstrated.skill:0'] }],
    }],
  };
  const dossiers = new Map([[id, { packet }]]);
  const rubricById = new Map([[id, computeRubric(brief, packet)]]);
  const validated = validateAiRanking(raw, dossiers, rubricById);
  assert.equal(validated.length, 1);
  assert.equal(validated[0].strengths[0].evidenceKeys[0], 'demonstrated.skill:0');
});

test('preprocess does not invent evidence keys', () => {
  const prepped = preprocessAiRankingResponse({
    candidates: [{ developerId: '00000000-0000-4000-8000-000000000099', strengths: [{ text: 'Fake', evidence_keys: ['made:up'] }] }],
  }, { allowedDeveloperIds: ['00000000-0000-4000-8000-000000000099'] });
  assert.equal(prepped.candidates[0].strengths[0].evidenceKeys[0], 'made:up');
});