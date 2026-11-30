import { createHash } from "node:crypto";
import { pdfTextDocument } from "../../tests/helpers/pdf-fixtures.js";
import { hashPassword } from "../passwords.js";
import { transaction } from "../db.js";
import { computeProjectMatches } from "../matching/run-match.js";
import { insertProjectMatchRun } from "../matching/persist-run.js";
import { ADMIN_ACCOUNT } from "./presentation-fixtures.js";
import { buildPresentationDataset } from "./presentation-generate.js";
import { applyDeveloperGrowth, resolveGrowthCatalog } from "./growth-seed-helpers.js";

async function findUserId(client, email) {
  const { rows } = await client.query("SELECT id FROM users WHERE lower(email) = lower($1)", [email]);
  return rows[0]?.id ?? null;
}

async function ensureUser(client, { role, email, firstName, lastName, passwordHash, verifyEmail }) {
  let id = await findUserId(client, email);
  if (!id) {
    const { rows } = await client.query(
      `INSERT INTO users(role,email,password_hash,first_name,last_name,account_status,email_verified_at)
       VALUES($1,lower($2),$3,$4,$5,'active',CASE WHEN $6 THEN NOW() ELSE NULL END)
       RETURNING id`,
      [role, email, passwordHash, firstName, lastName, verifyEmail],
    );
    id = rows[0].id;
    return { id, created: true };
  }
  return { id, created: false };
}

async function ensureVerification(client, userId, status) {
  const reviewedAt = status === "verified" ? new Date() : null;
  await client.query(
    `INSERT INTO account_verifications(user_id,status,submitted_at,reviewed_at)
     VALUES($1,$2::varchar,NOW(),$3)
     ON CONFLICT(user_id) DO UPDATE SET
       status = EXCLUDED.status,
       submitted_at = COALESCE(account_verifications.submitted_at, EXCLUDED.submitted_at),
       reviewed_at = CASE WHEN EXCLUDED.status = 'verified' THEN COALESCE(account_verifications.reviewed_at, NOW()) ELSE account_verifications.reviewed_at END`,
    [userId, status, reviewedAt],
  );
}

async function attachCv(client, userId, line) {
  if (!line) return;
  const { rows: existing } = await client.query(
    "SELECT 1 FROM profile_files WHERE user_id = $1 AND kind = 'cv' LIMIT 1",
    [userId],
  );
  if (existing[0]) return;
  const pdf = pdfTextDocument(line);
  const { rows: fileRows } = await client.query(
    `INSERT INTO profile_files(user_id,kind,original_name,mime_type,byte_size,content)
     VALUES($1,'cv','presentation-cv.pdf','application/pdf',$2,$3) RETURNING id`,
    [userId, pdf.length, pdf],
  );
  const excerpt = line.slice(0, 8000);
  const sha = createHash("sha256").update(excerpt).digest("hex");
  await client.query(
    `INSERT INTO profile_cv_text(file_id,user_id,extraction_status,extracted_text,content_sha256)
     VALUES($1,$2,'ok',$3,$4)
     ON CONFLICT(file_id) DO NOTHING`,
    [fileRows[0].id, userId, excerpt, sha],
  );
}

async function upsertDeveloper(client, dev, passwordHash, catalog) {
  const verifyEmail = dev.verification === "verified";
  const { id } = await ensureUser(client, {
    role: "developer",
    email: dev.email,
    firstName: dev.firstName,
    lastName: dev.lastName,
    passwordHash,
    verifyEmail,
  });
  const onboarded = dev.verification === "verified";
  await client.query(
    `INSERT INTO developer_profiles(
       user_id,preferred_position,location,github_url,bio,phone,education,skills,
       years_experience,career_path,weekly_hours,linkedin_url,portfolio_url,
       onboarding_step,onboarding_completed_at
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     ON CONFLICT(user_id) DO UPDATE SET
       preferred_position = EXCLUDED.preferred_position,
       location = EXCLUDED.location,
       github_url = EXCLUDED.github_url,
       bio = EXCLUDED.bio,
       phone = COALESCE(NULLIF(EXCLUDED.phone,''), developer_profiles.phone),
       education = EXCLUDED.education,
       skills = EXCLUDED.skills,
       years_experience = EXCLUDED.years_experience,
       career_path = EXCLUDED.career_path,
       weekly_hours = EXCLUDED.weekly_hours,
       linkedin_url = COALESCE(NULLIF(EXCLUDED.linkedin_url,''), developer_profiles.linkedin_url),
       portfolio_url = COALESCE(NULLIF(EXCLUDED.portfolio_url,''), developer_profiles.portfolio_url),
       onboarding_step = EXCLUDED.onboarding_step,
       onboarding_completed_at = EXCLUDED.onboarding_completed_at,
       updated_at = NOW()`,
    [
      id,
      dev.preferred_position,
      dev.location,
      dev.github_url ?? "",
      dev.bio ?? "",
      dev.phone ?? "",
      JSON.stringify(dev.education ?? []),
      dev.skills ?? [],
      dev.years_experience ?? 0,
      dev.career_path ?? "",
      dev.weekly_hours ?? 25,
      dev.linkedin_url ?? "",
      dev.portfolio_url ?? "",
      onboarded ? 9 : 3,
      onboarded ? new Date() : null,
    ],
  );
  await ensureVerification(client, id, dev.verification === "verified" ? "verified" : "pending");
  if (dev.verification === "verified" && catalog) {
    await applyDeveloperGrowth(client, id, dev.growth, catalog);
    await attachCv(client, id, dev.cvLine);
  }
  return id;
}

async function upsertCompany(client, company, passwordHash) {
  const { id: ownerId } = await ensureUser(client, {
    role: "company",
    email: company.email,
    firstName: company.firstName,
    lastName: company.lastName,
    passwordHash,
    verifyEmail: true,
  });
  const p = company.profile;
  await client.query(
    `INSERT INTO company_profiles(
       user_id,company_name,website,industry,company_size,location,contact_name,contact_title,about,
       registration_number,registration_country
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT(user_id) DO UPDATE SET
       company_name = EXCLUDED.company_name,
       website = EXCLUDED.website,
       industry = EXCLUDED.industry,
       company_size = EXCLUDED.company_size,
       location = EXCLUDED.location,
       contact_name = EXCLUDED.contact_name,
       contact_title = EXCLUDED.contact_title,
       about = EXCLUDED.about,
       registration_number = EXCLUDED.registration_number,
       registration_country = EXCLUDED.registration_country,
       updated_at = NOW()`,
  [
    ownerId,
    p.company_name,
    p.website,
    p.industry,
    p.company_size,
    p.location,
    p.contact_name,
    p.contact_title,
    p.about,
    p.registration_number ?? "",
    p.registration_country ?? "",
  ],
  );
  await ensureVerification(client, ownerId, "verified");

  for (const member of company.team ?? []) {
    const { id: memberId } = await ensureUser(client, {
      role: "company",
      email: member.email,
      firstName: member.firstName,
      lastName: member.lastName,
      passwordHash,
      verifyEmail: false,
    });
    await client.query(
      `INSERT INTO company_team_members(company_id,member_user_id,name,email,team_role,status,joined_at,invited_by)
       VALUES($1,$2,$3,lower($4),$5,'active',NOW(),$1)
       ON CONFLICT(company_id,email) DO UPDATE SET
         member_user_id = EXCLUDED.member_user_id,
         team_role = EXCLUDED.team_role,
         status = 'active',
         joined_at = COALESCE(company_team_members.joined_at, NOW())`,
      [ownerId, memberId, member.name, member.email, member.role],
    );
  }
  return ownerId;
}

async function ensureProject(client, ownerId, project) {
  const { rows: existing } = await client.query(
    "SELECT id, status FROM company_projects WHERE company_user_id = $1 AND title = $2",
    [ownerId, project.title],
  );
  if (existing[0]) return { id: existing[0].id, status: existing[0].status, created: false };

  const published = project.status !== "draft";
  const { rows } = await client.query(
    `INSERT INTO company_projects(
       company_user_id,title,project_type,status,created_by,weekly_hours,duration_weeks,published_at,matching_pool_size
     ) VALUES($1,$2,$3,$4,$1,$5,$6,$7,20)
     RETURNING id`,
    [ownerId, project.title, project.project_type, project.status, project.weekly_hours, project.duration_weeks, published ? new Date() : null],
  );
  const projectId = rows[0].id;
  const b = project.brief;
  await client.query(
    `INSERT INTO project_briefs(
       project_id,summary,career_path,skills,stack,difficulty,context_text,
       functional_requirements,technical_requirements,deliverables
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT(project_id) DO UPDATE SET
       summary = EXCLUDED.summary,
       career_path = EXCLUDED.career_path,
       skills = EXCLUDED.skills,
       stack = EXCLUDED.stack,
       difficulty = EXCLUDED.difficulty,
       context_text = EXCLUDED.context_text,
       functional_requirements = EXCLUDED.functional_requirements,
       technical_requirements = EXCLUDED.technical_requirements,
       deliverables = EXCLUDED.deliverables,
       updated_at = NOW()`,
    [
      projectId,
      b.summary,
      b.career_path,
      b.skills,
      b.stack,
      b.difficulty,
      b.context_text,
      b.functional_requirements,
      b.technical_requirements,
      b.deliverables,
    ],
  );
  return { id: projectId, status: project.status, created: true };
}

async function runMatchForProject(pool, companyUserId, projectId) {
  const preview = await pool.connect();
  let project;
  let brief;
  try {
    const { rows: projects } = await preview.query("SELECT * FROM company_projects WHERE id = $1 AND company_user_id = $2", [
      projectId,
      companyUserId,
    ]);
    project = projects[0];
    if (!project || !["ready", "matched"].includes(project.status)) return { skipped: true, reason: "not_ready" };
    brief = (await preview.query("SELECT * FROM project_briefs WHERE project_id = $1", [projectId])).rows[0];
    if (!brief) return { skipped: true, reason: "no_brief" };
    const { rows: proposed } = await preview.query(
      "SELECT 1 FROM project_matches WHERE project_id = $1 AND status = 'proposed' LIMIT 1",
      [projectId],
    );
    if (proposed[0]) return { skipped: true, reason: "already_matched" };
  } finally {
    preview.release();
  }

  const computed = await computeProjectMatches(pool, { project, brief });
  if (!computed.ok || !computed.matches?.length) {
    return { skipped: true, reason: computed.message || "no_matches" };
  }

  await transaction(pool, async client => {
    const locked = (await client.query("SELECT * FROM company_projects WHERE id = $1 FOR UPDATE", [projectId])).rows[0];
    if (!locked || !["ready", "matched"].includes(locked.status)) return;
    await client.query("DELETE FROM project_matches WHERE project_id = $1 AND status = 'proposed'", [projectId]);
    for (const match of computed.matches) {
      const legacyBreakdown = {
        ...match.breakdown,
        shortlist: match.candidateEvidence?.matching?.shortlistBreakdown || {},
      };
      await client.query(
        `INSERT INTO project_matches(project_id,developer_id,rank,total_score,breakdown,reasons,candidate_evidence)
         VALUES($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT(project_id,developer_id) DO NOTHING`,
        [
          projectId,
          match.developerId,
          match.rank,
          match.totalScore,
          JSON.stringify(legacyBreakdown),
          match.reasons,
          JSON.stringify(match.candidateEvidence ?? {}),
        ],
      );
    }
    await insertProjectMatchRun(client, projectId, computed.run, {
      durationMs: computed.durationMs,
      startedAt: computed.startedAt,
      finishedAt: computed.finishedAt,
    });
    await client.query("UPDATE company_projects SET status = 'matched' WHERE id = $1", [projectId]);
  });
  return { skipped: false, matchCount: computed.matches.length };
}

export async function seedPresentationDatabase(pool, { password, dataset: datasetOverride } = {}) {
  const dataset = datasetOverride ?? buildPresentationDataset();
  const { COMPANIES, DEVELOPERS } = dataset;
  const passwordHash = await hashPassword(password);
  const hasProjects = (
    await pool.query("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'company_projects'")
  ).rows[0];
  const hasGrowth = (
    await pool.query("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'growth_activities'")
  ).rows[0];
  const catalog = hasGrowth ? await resolveGrowthCatalog(pool) : null;

  const stats = {
    companies: 0,
    developers: 0,
    teamMembers: 0,
    projects: 0,
    matchesRun: 0,
    adminEnsured: false,
  };

  await transaction(pool, async client => {
    const admin = await ensureUser(client, {
      role: "admin",
      email: ADMIN_ACCOUNT.email,
      firstName: ADMIN_ACCOUNT.firstName,
      lastName: ADMIN_ACCOUNT.lastName,
      passwordHash,
      verifyEmail: true,
    });
    stats.adminEnsured = admin.created;

    for (const dev of DEVELOPERS) {
      await upsertDeveloper(client, dev, passwordHash, catalog);
      stats.developers++;
    }

    for (const company of COMPANIES) {
      const ownerId = await upsertCompany(client, company, passwordHash);
      stats.companies++;
      stats.teamMembers += company.team?.length ?? 0;

      if (hasProjects && company.projects?.length) {
        for (const project of company.projects) {
          const row = await ensureProject(client, ownerId, project);
          if (row.created) stats.projects++;
        }
      }
    }
  });

  if (hasProjects) {
    for (const company of COMPANIES) {
      const ownerId = await findUserId(pool, company.email);
      if (!ownerId) continue;
      for (const project of company.projects ?? []) {
        if (!project.runMatch) continue;
        const { rows } = await pool.query("SELECT id FROM company_projects WHERE company_user_id = $1 AND title = $2", [
          ownerId,
          project.title,
        ]);
        if (!rows[0]) continue;
        const result = await runMatchForProject(pool, ownerId, rows[0].id);
        if (!result.skipped) stats.matchesRun++;
      }
    }
  }

  return { stats, catalogLoaded: Boolean(catalog), meta: dataset.meta ?? {} };
}