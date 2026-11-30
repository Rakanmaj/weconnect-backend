import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { testDatabase } from './helpers/database.js';
import { hashPassword } from '../src/passwords.js';
import { buildDeveloperMatchPacket } from '../src/matching/dossier/build-packet.js';
import { ensureDeveloperDossier, getCachedDossier } from '../src/matching/dossier/store.js';
import { loadEligibleDevelopers } from '../src/matching/eligible.js';
import { scoreForShortlist, shortlistCandidates } from '../src/matching/shortlist.js';
import { packetDigest } from '../src/matching/digest.js';

let fixture;
let developerA;
let developerB;
let developerJunior;

before(async () => {
  fixture = await testDatabase();
  const load = name => readFile(new URL(`../database/${name}`, import.meta.url), 'utf8');
  for (const name of [
    '003_developer_growth.sql',
    '008_company_marketplace.sql',
    '010_project_delivery_and_performance.sql',
    '011_matching_dossiers.sql',
    '012_project_matching_settings.sql',
    '013_cv_extraction_status.sql',
  ]) {
    await fixture.db.exec(await load(name));
  }
  const hash = await hashPassword('MatchingDossier2026!');
  async function mkDev(email, profile) {
    const { rows: [{ id }] } = await fixture.pool.query(
      `INSERT INTO users(role,email,password_hash,first_name,last_name,account_status,email_verified_at)
       VALUES('developer',$1,$2,$3,'Dev','active',NOW()) RETURNING id`,
      [email, hash, profile.firstName],
    );
    await fixture.pool.query(
      `INSERT INTO developer_profiles(user_id,career_path,skills,bio,years_experience,weekly_hours)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [id, profile.careerPath, profile.skills, profile.bio || '', profile.yearsExperience ?? 2, profile.weeklyHours ?? 25],
    );
    await fixture.pool.query(
      `INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')`,
      [id],
    );
    return id;
  }
  developerA = await mkDev('demonstrated@example.test', {
    firstName: 'Ada',
    careerPath: 'Backend Developer',
    skills: ['PostgreSQL'],
    yearsExperience: 1,
  });
  developerB = await mkDev('claimed@example.test', {
    firstName: 'Ben',
    careerPath: 'Frontend Developer',
    skills: ['React', 'JavaScript', 'Node.js'],
    yearsExperience: 3,
  });
  developerJunior = await mkDev('junior@example.test', {
    firstName: 'Jay',
    careerPath: 'Full-Stack Developer',
    skills: ['React'],
    yearsExperience: 1,
  });
  const { rows: [activity] } = await fixture.pool.query(
    `SELECT a.id, a.published_version, s.name AS skill_name
     FROM growth_activities a
     LEFT JOIN growth_skills s ON s.id = a.skill_id
     WHERE a.kind='challenge' AND a.published_version IS NOT NULL
     LIMIT 1`,
  );
  if (activity) {
    const { rows: [{ id: attemptId }] } = await fixture.pool.query(
      `INSERT INTO growth_attempts(user_id,activity_id,version,status,score,submitted_at)
       VALUES($1,$2,$3,'passed',95,NOW()) RETURNING id`,
      [developerA, activity.id, activity.published_version],
    );
    await fixture.pool.query(
      `INSERT INTO growth_completions(user_id,activity_id,attempt_id,completed_at)
       VALUES($1,$2,$3,NOW())`,
      [developerA, activity.id, attemptId],
    );
  }
  await fixture.pool.query(
    `UPDATE developer_profiles SET skills=ARRAY['React','JavaScript']::text[] WHERE user_id=$1`,
    [developerA],
  );
});

after(async () => {
  await fixture?.pool.end();
});

test('packetDigest is stable for identical objects', () => {
  const payload = { a: 1, b: [2, 3] };
  assert.equal(packetDigest(payload), packetDigest({ ...payload }));
});

test('shortlist prefers demonstrated skill overlap over claimed-only tags', () => {
  const brief = { career_path: 'Frontend Developer', skills: ['React', 'JavaScript'] };
  const packetA = {
    claimed: { skills: ['React', 'JavaScript'] },
    demonstrated: { skills: ['React', 'JavaScript'], completionCount: 3, assessments: [], companyProjects: [], milestonesAccepted: 0 },
    identity: { careerPath: 'Backend Developer' },
  };
  const packetB = {
    claimed: { skills: ['React', 'JavaScript', 'Node.js'] },
    demonstrated: { skills: [], completionCount: 0, assessments: [], companyProjects: [], milestonesAccepted: 0 },
    identity: { careerPath: 'Frontend Developer' },
  };
  const scoreA = scoreForShortlist(brief, { id: developerA, career_path: 'Backend Developer', skills: packetA.claimed.skills, completions: 3, practice_skills: packetA.demonstrated.skills }, packetA);
  const scoreB = scoreForShortlist(brief, { id: developerB, career_path: 'Frontend Developer', skills: packetB.claimed.skills, completions: 0, practice_skills: [] }, packetB);
  assert.ok(scoreA.total > scoreB.total, 'Demonstrated overlap should outrank path + claimed-only');
});

test('shortlist does not hard-exclude alternate career paths from the pool', () => {
  const brief = { career_path: 'Frontend Developer', skills: ['React'] };
  const rows = [
    { id: 'x', career_path: 'Backend Developer', skills: ['React'], completions: 2, practice_skills: ['React'], placement_score: 88 },
    { id: 'y', career_path: 'Frontend Developer', skills: [], completions: 0, practice_skills: [], placement_score: null },
  ];
  const dossiers = new Map([
    ['x', { packet: { claimed: { skills: ['React'] }, demonstrated: { skills: ['React'], completionCount: 2, assessments: [{ bestScore: 88 }], companyProjects: [], milestonesAccepted: 1 }, identity: { careerPath: 'Backend Developer' } } }],
    ['y', { packet: { claimed: { skills: [] }, demonstrated: { skills: [], completionCount: 0, assessments: [], companyProjects: [], milestonesAccepted: 0 }, identity: { careerPath: 'Frontend Developer' } } }],
  ]);
  const { candidates } = shortlistCandidates(brief, rows, dossiers, 20);
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].row.id, 'x');
});

test('buildDeveloperMatchPacket separates claimed and demonstrated skills', async () => {
  const client = await fixture.pool.connect();
  try {
    const built = await buildDeveloperMatchPacket(client, developerA);
    assert.ok(built);
    assert.ok(built.packet.claimed.skills.includes('React'));
    assert.deepEqual(built.packet.demonstrated.assessments, []);
    assert.ok(Array.isArray(built.packet.sources));
    assert.ok(built.packetText.includes('Claimed skills'));
    assert.ok(built.packetText.includes('Demonstrated skills'));
    assert.ok(built.packet.unknown.some(row => row.field === 'assessments'));
  } finally {
    client.release();
  }
});

test('ensureDeveloperDossier caches packet in developer_matching_dossiers', async () => {
  const client = await fixture.pool.connect();
  try {
    const first = await ensureDeveloperDossier(client, developerB);
    assert.equal(first.fromCache, false);
    assert.ok(first.packet?.identity?.developerId === developerB);
    const cached = await getCachedDossier(client, developerB);
    assert.ok(cached?.packet_digest);
    const second = await ensureDeveloperDossier(client, developerB);
    assert.equal(second.fromCache, true);
    await ensureDeveloperDossier(client, developerB, { force: true });
    const afterForce = await getCachedDossier(client, developerB);
    assert.ok(afterForce.revision >= 1);
  } finally {
    client.release();
  }
});

test('loadEligibleDevelopers honors per-project matching_experience_max only', async () => {
  const hash = await hashPassword('x');
  const { rows: [{ id: companyId }] } = await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,email_verified_at)
     VALUES('company','match-co@example.test',$1,'Co',NOW()) RETURNING id`,
    [hash],
  );
  await fixture.pool.query(
    `INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title)
     VALUES($1,'Co','https://x','Tech','1-10','Amman','A','B')`,
    [companyId],
  );
  const { rows: [{ id: projectId }] } = await fixture.pool.query(
    `INSERT INTO company_projects(company_user_id,title,project_type,status,created_by,weekly_hours,matching_experience_max,matching_pool_size)
     VALUES($1,'Junior sprint','paid','ready',$1,20,1,20) RETURNING id`,
    [companyId],
  );
  const project = (await fixture.pool.query(
    `SELECT id, weekly_hours, matching_experience_max, matching_pool_size FROM company_projects WHERE id=$1`,
    [projectId],
  )).rows[0];
  const client = await fixture.pool.connect();
  try {
    const eligible = await loadEligibleDevelopers(client, project);
    const ids = new Set(eligible.map(row => row.id));
    assert.ok(ids.has(developerA));
    assert.ok(ids.has(developerJunior));
    assert.equal(ids.has(developerB), false);
  } finally {
    client.release();
  }
});