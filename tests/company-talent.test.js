import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { testDatabase } from './helpers/database.js';

const password = 'TalentView2026!';
const origin = 'http://localhost:3000';
const config = { webOrigins: [origin], appUrl: origin, secureCookies: false, sessionDays: 7, authLimit: 1000, recoveryLimit: 1000, production: false };

let fixture, app, owner, developerId, outsider;

async function login(email) {
  const response = await request(app).post('/api/auth/login').set('Origin', origin).send({ email, password, role: 'company' });
  return response.headers['set-cookie'][0].split(';')[0];
}

before(async () => {
  fixture = await testDatabase();
  await fixture.db.exec(await readFile(new URL('../database/003_developer_growth.sql', import.meta.url), 'utf8'));
  await fixture.db.exec(await readFile(new URL('../database/008_company_marketplace.sql', import.meta.url), 'utf8'));
  await fixture.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
  app = createApp({ pool: fixture.pool, config, logger: { error() {} } });
  const hash = await hashPassword(password);

  const company = await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,last_name,email_verified_at)
     VALUES('company','owner@talent.example',$1,'Owner','Co',NOW()) RETURNING id`,
    [hash],
  );
  owner = company.rows[0].id;
  await fixture.pool.query(
    `INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title)
     VALUES($1,'Talent Co','https://example.com','Tech','11-50','Amman','O','O')`,
    [owner],
  );

  const dev = await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,last_name,email_verified_at)
     VALUES('developer','dev@talent.example',$1,'Dev','Eloper',NOW()) RETURNING id`,
    [hash],
  );
  developerId = dev.rows[0].id;
  await fixture.pool.query(
    `INSERT INTO developer_profiles(user_id,preferred_position,location,skills,career_path,bio)
     VALUES($1,'Full-Stack Developer','Amman',ARRAY['React','Node.js'],'Full-Stack Developer','Builder bio')`,
    [developerId],
  );
  await fixture.pool.query(`INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')`, [developerId]);

  const other = await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,email_verified_at)
     VALUES('developer','other@talent.example',$1,'Other',NOW()) RETURNING id`,
    [hash],
  );
  outsider = other.rows[0].id;
  await fixture.pool.query(`INSERT INTO developer_profiles(user_id,preferred_position,location) VALUES($1,'Frontend','Cairo')`, [outsider]);

  const project = await fixture.pool.query(
    `INSERT INTO company_projects(company_user_id,title,project_type,status,created_by)
     VALUES($1,'Match project','training','matched',$1) RETURNING id`,
    [owner],
  );
  await fixture.pool.query(
    `INSERT INTO project_matches(project_id,developer_id,rank,total_score,breakdown,reasons)
     VALUES($1,$2,1,88,'{}',ARRAY['Good fit'])`,
    [project.rows[0].id, developerId],
  );
});

after(async () => {
  await fixture?.pool.end();
});

test('company with a project match can load developer talent profile', async () => {
  const cookie = await login('owner@talent.example');
  const response = await request(app).get(`/api/company/talent/${developerId}`).set('Cookie', cookie);
  assert.equal(response.status, 200);
  assert.equal(response.body.developer.name, 'Dev Eloper');
  assert.ok(response.body.skills.claimed.includes('React'));
});

test('company cannot load developers outside their match pool', async () => {
  const cookie = await login('owner@talent.example');
  const response = await request(app).get(`/api/company/talent/${outsider}`).set('Cookie', cookie);
  assert.equal(response.status, 404);
});