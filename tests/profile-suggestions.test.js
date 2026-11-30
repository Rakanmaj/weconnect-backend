import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { testDatabase } from './helpers/database.js';

const password = 'Suggestions2026!';
const origin = 'http://localhost:3000';

let fixture, app, developerId, devCookie;

before(async () => {
  fixture = await testDatabase();
  await fixture.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
  for (const file of ['003_developer_growth.sql', '008_company_marketplace.sql', '011_matching_dossiers.sql', '015_profile_suggestions.sql']) {
    await fixture.db.exec(await readFile(new URL(`../database/${file}`, import.meta.url), 'utf8'));
  }
  app = createApp({
    pool: fixture.pool,
    config: { webOrigins: [origin], authLimit: 1000, sessionDays: 7, secureCookies: false },
    logger: { error() {} },
  });
  const hash = await hashPassword(password);
  const dev = await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,last_name,email_verified_at)
     VALUES('developer','suggest@example.com',$1,'Sam','Dev',NOW()) RETURNING id`,
    [hash],
  );
  developerId = dev.rows[0].id;
  await fixture.pool.query(
    `INSERT INTO developer_profiles(user_id,preferred_position,location,skills,career_path,bio)
     VALUES($1,'Full-Stack Developer','Amman',ARRAY['React'],'Full-Stack Developer','Short bio')`,
    [developerId],
  );
  await fixture.pool.query(`INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')`, [developerId]);
  const packet = {
    identity: { careerPath: 'Full-Stack Developer' },
    claimed: { yearsExperience: 4 },
    demonstrated: { skills: ['TypeScript', 'PostgreSQL'], assessments: [{ title: 'JS fundamentals' }] },
  };
  await fixture.pool.query(
    `INSERT INTO developer_matching_dossiers(developer_id, revision, packet, packet_digest, built_at)
     VALUES($1, 1, $2::jsonb, 'digest', NOW())`,
    [developerId, JSON.stringify(packet)],
  );
  const login = await request(app).post('/api/auth/login').set('Origin', origin).send({ email: 'suggest@example.com', password, role: 'developer' });
  devCookie = login.headers['set-cookie'][0].split(';')[0];
});

after(async () => {
  await fixture?.pool.end();
});

test('profile suggestions generate, accept skills update, and reject pending items', async () => {
  const empty = await request(app).get('/api/profile/suggestions').set('Origin', origin).set('Cookie', devCookie);
  assert.equal(empty.status, 200);
  assert.ok(Array.isArray(empty.body.items));

  const generated = await request(app)
    .post('/api/profile/suggestions/generate')
    .set('Origin', origin)
    .set('Cookie', devCookie)
    .set('Content-Type', 'application/json')
    .send({});
  assert.equal(generated.status, 200);
  assert.ok(generated.body.items.length >= 1);
  const skillSuggestion = generated.body.items.find(row => row.field === 'skills');
  assert.ok(skillSuggestion);

  const accepted = await request(app)
    .post(`/api/profile/suggestions/${skillSuggestion.id}/decide`)
    .set('Origin', origin)
    .set('Cookie', devCookie)
    .set('Content-Type', 'application/json')
    .send({ accept: true });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.item.status, 'accepted');

  const profile = await fixture.pool.query('SELECT skills FROM developer_profiles WHERE user_id=$1', [developerId]);
  assert.ok(profile.rows[0].skills.some(s => String(s).toLowerCase().includes('typescript')));

  const regen = await request(app)
    .post('/api/profile/suggestions/generate')
    .set('Origin', origin)
    .set('Cookie', devCookie)
    .set('Content-Type', 'application/json')
    .send({});
  assert.equal(regen.status, 200);
  const pending = regen.body.items.filter(row => row.status === 'pending');
  if (pending[0]) {
    const rejected = await request(app)
      .post(`/api/profile/suggestions/${pending[0].id}/decide`)
      .set('Origin', origin)
      .set('Cookie', devCookie)
      .set('Content-Type', 'application/json')
      .send({ accept: false });
    assert.equal(rejected.body.item.status, 'rejected');
  }
});