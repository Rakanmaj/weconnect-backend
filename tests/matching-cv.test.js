import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { testDatabase } from './helpers/database.js';
import { extractPdfText } from '../src/matching/cv/extract-pdf.js';
import { syncCvExtractionForFile } from '../src/matching/cv/sync.js';
import { sha256Buffer } from '../src/matching/digest.js';
import { buildDeveloperMatchPacket } from '../src/matching/dossier/build-packet.js';
import { ensureDeveloperDossier } from '../src/matching/dossier/store.js';
import { loadEligibleDevelopers } from '../src/matching/eligible.js';
import {
  legacyWeek2CvStub,
  pdfInvalidTrailer,
  pdfScannedPlaceholder,
  pdfTextDocument,
} from './helpers/pdf-fixtures.js';

const origin = 'http://localhost:3000';
const password = 'MatchingCvTest2026!';

let fixture;
let app;
let dev;
let company;
let developerWithoutCv;

const upload = (actor, bytes, name = 'cv.pdf') => request(app)
  .post('/api/files/cv')
  .set('Origin', origin)
  .set('Cookie', actor.cookie)
  .attach('file', bytes, { filename: name, contentType: 'application/pdf' });

before(async () => {
  fixture = await testDatabase();
  const load = name => readFile(new URL(`../database/${name}`, import.meta.url), 'utf8');
  for (const name of [
    '003_developer_growth.sql',
    '008_company_marketplace.sql',
    '010_project_delivery_and_performance.sql',
    '011_matching_dossiers.sql',
    '013_cv_extraction_status.sql',
  ]) {
    await fixture.db.exec(await load(name));
  }
  const hash = await hashPassword(password);
  app = createApp({
    pool: fixture.pool,
    config: { webOrigins: [origin], authLimit: 1000, sessionDays: 7, secureCookies: false },
    logger: { error() {} },
    sendMail: async () => {},
  });
  async function login(email, role, withProfile = true) {
    const { rows: [{ id }] } = await fixture.pool.query(
      `INSERT INTO users(role,email,password_hash,first_name,last_name,email_verified_at,account_status)
       VALUES($1,$2,$3,$4,'User',NOW(),'active') RETURNING id`,
      [role, email, hash, role],
    );
    if (role === 'developer' && withProfile) {
      await fixture.pool.query(
        `INSERT INTO developer_profiles(user_id,location,preferred_position,skills,weekly_hours)
         VALUES($1,'Amman','Full-Stack Developer',ARRAY['React']::text[],25)`,
        [id],
      );
      await fixture.pool.query(
        `INSERT INTO account_verifications(user_id,status) VALUES($1,'verified') ON CONFLICT(user_id) DO UPDATE SET status='verified'`,
        [id],
      );
    } else if (role === 'company') {
      await fixture.pool.query(
        `INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title)
         VALUES($1,'Acme','https://acme.test','Tech','1-10','Amman','A','B')`,
        [id],
      );
    }
    const loginRes = await request(app).post('/api/auth/login').set('Origin', origin).send({ email, password, role }).expect(200);
    const cookie = loginRes.headers['set-cookie'][0].split(';')[0];
    return { id, cookie };
  }
  dev = await login('dev-cv@example.test', 'developer');
  company = await login('co-cv@example.test', 'company');
  developerWithoutCv = await login('no-cv@example.test', 'developer');
});

after(async () => {
  await fixture?.pool.end();
});

test('extractPdfText succeeds on text-based PDFs', async () => {
  const result = await extractPdfText(pdfTextDocument());
  assert.equal(result.status, 'ok');
  assert.ok(result.text.length > 40);
  assert.ok(/React/.test(result.text));
});

test('extractPdfText marks scan-like PDFs as ocr_required', async () => {
  const scan = await extractPdfText(pdfScannedPlaceholder());
  assert.equal(scan.status, 'ocr_required');
  assert.equal(scan.text, '');
  assert.ok(scan.pages >= 2);
});

test('extractPdfText marks password-protected PDFs as failed with password_protected reason', async () => {
  const root = dirname(fileURLToPath(import.meta.url));
  const encrypted = await readFile(join(root, 'fixtures', 'password-protected.pdf'));
  const result = await extractPdfText(encrypted);
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'password_protected');
  assert.equal(result.text, '');
});

test('prepareCvExtraction reuses user-level SHA across new file_id on CV replace', async () => {
  const buf = pdfTextDocument('Reuse this CV text for matching deduplication check.');
  const first = await upload(dev, buf, 'original.pdf').expect(201);
  const second = await upload(dev, buf, 'reupload-same-bytes.pdf').expect(201);
  assert.notEqual(first.body.file.id, second.body.file.id);
  const { rows } = await fixture.pool.query(
    `SELECT file_id, content_sha256, extraction_status FROM profile_cv_text WHERE user_id=$1 ORDER BY extracted_at`,
    [dev.id],
  );
  const secondRow = rows.find(row => row.file_id === second.body.file.id);
  assert.equal(secondRow.extraction_status, 'ok');
  assert.equal(rows[0].content_sha256, rows.at(-1).content_sha256);
});

test('extractPdfText fails gracefully on invalid and legacy stub PDFs', async () => {
  assert.equal((await extractPdfText(pdfInvalidTrailer())).status, 'failed');
  assert.equal((await extractPdfText(legacyWeek2CvStub)).status, 'failed');
});

test('extractPdfText treats single-page blank PDFs as ocr_required not stored text', async () => {
  const blank = pdfScannedPlaceholder();
  const onePage = Buffer.from(blank.toString('latin1').replace('Count 2', 'Count 1').replace('3 0 R 4 0 R', '3 0 R'), 'latin1');
  const result = await extractPdfText(onePage);
  assert.equal(result.status, 'ocr_required');
  assert.equal(result.text, '');
});

test('syncCvExtractionForFile skips unchanged SHA-256', async () => {
  const buf = pdfTextDocument();
  const sha = sha256Buffer(buf);
  const { rows: [{ id: fileId }] } = await fixture.pool.query(
    `INSERT INTO profile_files(user_id,kind,original_name,mime_type,byte_size,content)
     VALUES($1,'cv','t.pdf','application/pdf',$2,$3) RETURNING id`,
    [dev.id, buf.length, buf],
  );
  const client = await fixture.pool.connect();
  try {
    const first = await syncCvExtractionForFile(client, { fileId, userId: dev.id, buffer: buf, mimeType: 'application/pdf' });
    assert.equal(first.skipped, false);
    assert.equal(first.status, 'ok');
    const second = await syncCvExtractionForFile(client, { fileId, userId: dev.id, buffer: buf, mimeType: 'application/pdf' });
    assert.equal(second.skipped, true);
    const { rows: [row] } = await client.query('SELECT content_sha256, extraction_status FROM profile_cv_text WHERE file_id=$1', [fileId]);
    assert.equal(row.content_sha256, sha);
  } finally {
    client.release();
  }
});

test('CV upload stores extraction, replaces file, and refreshes matching dossier', async () => {
  const good = pdfTextDocument();
  const first = await upload(dev, good, 'first.pdf').expect(201);
  const { rows: [cvRow] } = await fixture.pool.query(
    'SELECT extraction_status, length(extracted_text)::int AS len FROM profile_cv_text WHERE file_id=$1',
    [first.body.file.id],
  );
  assert.equal(cvRow.extraction_status, 'ok');
  assert.ok(cvRow.len > 0);

  const client = await fixture.pool.connect();
  let revisionBefore;
  try {
    await ensureDeveloperDossier(client, dev.id, { force: true });
    revisionBefore = (await client.query('SELECT revision FROM developer_matching_dossiers WHERE developer_id=$1', [dev.id])).rows[0].revision;
  } finally {
    client.release();
  }

  const second = await upload(dev, pdfScannedPlaceholder(), 'scan.pdf').expect(201);
  assert.notEqual(second.body.file.id, first.body.file.id);
  await fixture.pool.query('SELECT 1 FROM profile_cv_text WHERE file_id=$1', [first.body.file.id]).then(({ rows }) => assert.equal(rows.length, 0));

  const { rows: [scanRow] } = await fixture.pool.query(
    'SELECT extraction_status FROM profile_cv_text WHERE file_id=$1',
    [second.body.file.id],
  );
  assert.equal(scanRow.extraction_status, 'ocr_required');

  const client2 = await fixture.pool.connect();
  try {
    const revisionAfter = (await client2.query('SELECT revision FROM developer_matching_dossiers WHERE developer_id=$1', [dev.id])).rows[0];
    assert.equal(revisionAfter, undefined);
    const rebuilt = await buildDeveloperMatchPacket(client2, dev.id);
    assert.equal(rebuilt.packet.cv.extractionStatus, 'ocr_required');
    assert.ok(!rebuilt.packetText.includes('Senior software'));
  } finally {
    client2.release();
  }

  assert.ok(revisionBefore >= 1);
});

test('upload still succeeds when PDF parsing fails and records failed status', async () => {
  const res = await upload(dev, legacyWeek2CvStub, 'broken.pdf').expect(201);
  const { rows: [row] } = await fixture.pool.query(
    'SELECT extraction_status, length(extracted_text)::int AS len FROM profile_cv_text WHERE file_id=$1',
    [res.body.file.id],
  );
  assert.equal(row.extraction_status, 'failed');
  assert.equal(row.len, 0);
});

test('developers without CVs remain eligible for matching pool SQL', async () => {
  const project = { weekly_hours: 10, matching_experience_max: null };
  const client = await fixture.pool.connect();
  try {
    const eligible = await loadEligibleDevelopers(client, project);
    assert.ok(eligible.some(row => row.id === developerWithoutCv.id));
  } finally {
    client.release();
  }
});

test('extracted CV text is never exposed on profile or file download APIs', async () => {
  const profileRes = await request(app).get('/api/profile').set('Cookie', dev.cookie).expect(200);
  const profileJson = JSON.stringify(profileRes.body);
  assert.equal(profileJson.includes('extracted_text'), false);
  assert.equal(profileJson.includes('Senior software'), false);
  const cvFile = profileRes.body.files?.find(file => file.kind === 'cv');
  assert.ok(cvFile?.id);
  const download = await request(app).get('/api/files/' + cvFile.id).set('Cookie', dev.cookie).expect(200);
  assert.equal(download.headers['content-type'], 'application/pdf');
  assert.equal(String(download.text || '').includes('Senior software'), false);
});