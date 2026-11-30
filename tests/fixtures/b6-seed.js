import { readFile } from "node:fs/promises";
import { pdfTextDocument } from "../helpers/pdf-fixtures.js";
import { B6_DEVELOPERS, B6_EMAIL_DOMAIN } from "./b6-synthetic-personas.js";

export async function loadB6Schema(fixture) {
  const schema = name => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");
  await fixture.db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)");
  for (const name of [
    "003_developer_growth.sql",
    "008_company_marketplace.sql",
    "010_project_delivery_and_performance.sql",
    "011_matching_dossiers.sql",
    "012_project_matching_settings.sql",
    "013_cv_extraction_status.sql",
    "014_match_run_audit.sql",
  ]) {
    await fixture.db.exec(await schema(name));
  }
}

export async function ensureGrowthCatalog(pool) {
  const { rows: existing } = await pool.query(
    "SELECT id FROM growth_activities WHERE kind='challenge' AND published_version IS NOT NULL LIMIT 1",
  );
  if (existing[0]) return;

  const { rows: skillRows } = await pool.query(
    `INSERT INTO growth_skills(slug,name,description,career_paths,status)
     VALUES('react','React','B6 synthetic skill',ARRAY['Full-Stack Developer','Frontend Developer'],'published')
     ON CONFLICT(slug) DO UPDATE SET status='published'
     RETURNING id`,
  );
  const skillId = skillRows[0].id;

  const { rows: challengeRows } = await pool.query(
    `INSERT INTO growth_activities(slug,kind,skill_id,position,published_version)
     VALUES('b6-react-challenge','challenge',$1,1,1)
     ON CONFLICT(slug) DO UPDATE SET published_version=COALESCE(growth_activities.published_version,1)
     RETURNING id, published_version`,
    [skillId],
  );
  const challengeId = challengeRows[0].id;
  await pool.query(
    `INSERT INTO growth_activity_versions(activity_id,version,title,description,career_paths,status)
     VALUES($1,1,'B6 React challenge','Synthetic lab',ARRAY['Full-Stack Developer'],'published')
     ON CONFLICT(activity_id,version) DO NOTHING`,
    [challengeId],
  );

  const { rows: assessRows } = await pool.query(
    `INSERT INTO growth_activities(slug,kind,position,published_version)
     VALUES('b6-placement-assessment','assessment',1,1)
     ON CONFLICT(slug) DO UPDATE SET published_version=COALESCE(growth_activities.published_version,1)
     RETURNING id`,
  );
  await pool.query(
    `INSERT INTO growth_activity_versions(activity_id,version,title,description,career_paths,status,pass_score)
     VALUES($1,1,'B6 Placement','Synthetic assessment',ARRAY['Full-Stack Developer'],'published',70)
     ON CONFLICT(activity_id,version) DO NOTHING`,
    [assessRows[0].id],
  );
}

export async function resolveGrowthIds(pool) {
  const challenges = (await pool.query(
    `SELECT a.id, a.slug, s.slug AS skill_slug
     FROM growth_activities a
     LEFT JOIN growth_skills s ON s.id = a.skill_id
     WHERE a.kind = 'challenge' AND a.published_version IS NOT NULL`,
  )).rows;
  const assessments = (await pool.query(
    `SELECT id, slug FROM growth_activities WHERE kind = 'assessment' AND published_version IS NOT NULL`,
  )).rows;
  const bySkill = Object.fromEntries(challenges.filter(r => r.skill_slug).map(r => [r.skill_slug, r.id]));
  const defaultChallenge = challenges[0]?.id;
  const defaultAssessment = assessments[0]?.id;
  return { defaultChallenge, defaultAssessment, bySkill, challenges, assessments };
}

async function addCompletion(pool, userId, activityId, score = 88) {
  const { rows: [{ version }] } = await pool.query(
    "SELECT published_version AS version FROM growth_activities WHERE id = $1",
    [activityId],
  );
  const { rows: [{ id: attemptId }] } = await pool.query(
    `INSERT INTO growth_attempts(user_id,activity_id,version,status,score,submitted_at)
     VALUES($1,$2,$3,'passed',$4,NOW()) RETURNING id`,
    [userId, activityId, version, score],
  );
  await pool.query(
    `INSERT INTO growth_completions(user_id,activity_id,attempt_id,completed_at)
     VALUES($1,$2,$3,NOW()) ON CONFLICT DO NOTHING`,
    [userId, activityId, attemptId],
  );
}

async function addAssessment(pool, userId, activityId, score) {
  const { rows: [{ version }] } = await pool.query(
    "SELECT published_version AS version FROM growth_activities WHERE id = $1",
    [activityId],
  );
  await pool.query(
    `INSERT INTO growth_attempts(user_id,activity_id,version,status,score,submitted_at)
     VALUES($1,$2,$3,'passed',$4,NOW())`,
    [userId, activityId, version, score],
  );
}

async function attachCv(pool, userId, text) {
  const pdf = pdfTextDocument(text);
  const { rows: [{ id: fileId }] } = await pool.query(
    `INSERT INTO profile_files(user_id,kind,original_name,mime_type,byte_size,content)
     VALUES($1,'cv','b6-cv.pdf','application/pdf',$2,$3) RETURNING id`,
    [userId, pdf.length, pdf],
  );
  const excerpt = text.slice(0, 8000);
  await pool.query(
    `INSERT INTO profile_cv_text(file_id,user_id,extraction_status,extracted_text,content_sha256)
     VALUES($1,$2,'ok',$3,$4)`,
    [fileId, userId, excerpt, `b6-sha256-${fileId}`],
  );
}

export async function seedB6Developers(pool, hash, growth) {
  const idsBySlug = new Map();
  for (const persona of B6_DEVELOPERS) {
    const email = `${persona.slug}@${B6_EMAIL_DOMAIN}`;
    const { rows: [{ id }] } = await pool.query(
      `INSERT INTO users(role,email,password_hash,first_name,last_name,account_status,email_verified_at)
       VALUES('developer',$1,$2,$3,'B6','active',NOW()) RETURNING id`,
      [email, hash, persona.firstName],
    );
    await pool.query(
      `INSERT INTO developer_profiles(user_id,career_path,skills,years_experience,weekly_hours,bio)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [id, persona.careerPath, persona.skills, persona.yearsExperience, persona.weeklyHours, persona.bio ?? `B6 synthetic — ${persona.label}`],
    );
    await pool.query(`INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')`, [id]);

    const challengeId = (persona.challengeSkill && growth.bySkill[persona.challengeSkill]) || growth.defaultChallenge;
    const n = persona.challenges ?? 0;
    if (challengeId) {
      for (let i = 0; i < n; i++) await addCompletion(pool, id, challengeId, 80 + i);
    }
    if (persona.assessmentScore != null && growth.defaultAssessment) {
      await addAssessment(pool, id, growth.defaultAssessment, persona.assessmentScore);
    }
    if (persona.cv) {
      await attachCv(pool, id, persona.cvText || "B6 synthetic CV with React and Node delivery.");
    }
    idsBySlug.set(persona.slug, id);
  }
  return idsBySlug;
}

export async function seedB6Company(pool, hash) {
  const email = `owner@${B6_EMAIL_DOMAIN}`;
  const { rows: [{ id }] } = await pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,email_verified_at)
     VALUES('company',$1,$2,'B6Owner',NOW()) RETURNING id`,
    [email, hash],
  );
  await pool.query(
    `INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title)
     VALUES($1,'B6 Validation Co','https://b6.invalid','Tech','1-10','Amman','Owner','Owner')`,
    [id],
  );
  await pool.query(`INSERT INTO account_verifications(user_id,status) VALUES($1,'verified')`, [id]);
  return { id, email };
}