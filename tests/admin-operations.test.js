import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { testDatabase } from './helpers/database.js';

const password = 'AdminOps2026!';
const origin = 'http://localhost:3000';

let fixture, app, adminCookie, projectId;

before(async () => {
  fixture = await testDatabase();
  await fixture.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
  for (const file of ['008_company_marketplace.sql', '010_project_delivery_and_performance.sql']) {
    await fixture.db.exec(await readFile(new URL(`../database/${file}`, import.meta.url), 'utf8'));
  }
  app = createApp({
    pool: fixture.pool,
    config: { webOrigins: [origin], authLimit: 1000, sessionDays: 7, secureCookies: false },
    logger: { error() {} },
  });
  const hash = await hashPassword(password);
  await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,email_verified_at)
     VALUES('admin','ops@example.com',$1,'Ops',NOW())`,
    [hash],
  );
  const company = await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,email_verified_at)
     VALUES('company','co@example.com',$1,'Co',NOW()) RETURNING id`,
    [hash],
  );
  await fixture.pool.query(
    `INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title)
     VALUES($1,'Ops Co','https://example.com','Tech','1-10','Amman','A','A')`,
    [company.rows[0].id],
  );
  const companyId = company.rows[0].id;
  const project = await fixture.pool.query(
    `INSERT INTO company_projects(company_user_id,title,project_type,status,created_by)
     VALUES($1,'Ops dashboard','paid','ready',$1) RETURNING id`,
    [companyId],
  );
  projectId = project.rows[0].id;

  const login = await request(app).post('/api/auth/login').set('Origin', origin).send({ email: 'ops@example.com', password, role: 'admin' });
  adminCookie = login.headers['set-cookie'][0].split(';')[0];
});

after(async () => {
  await fixture?.pool.end();
});

test('admin operations dashboard and project list expose live counts', async () => {
  const dash = await request(app).get('/api/admin/operations/dashboard').set('Origin', origin).set('Cookie', adminCookie);
  assert.equal(dash.status, 200);
  assert.ok(typeof dash.body.metrics.companies === 'number');
  assert.ok(dash.body.metrics.companies >= 1);

  const list = await request(app).get('/api/admin/operations/projects').set('Origin', origin).set('Cookie', adminCookie);
  assert.equal(list.status, 200);
  assert.ok(list.body.items.some(row => row.id === projectId));

  const detail = await request(app).get(`/api/admin/operations/projects/${projectId}`).set('Origin', origin).set('Cookie', adminCookie);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.project.id, projectId);
  assert.ok(Array.isArray(detail.body.milestones));
});