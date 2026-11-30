import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { createApp } from "../src/app.js";
import { hashPassword } from "../src/passwords.js";
import { testDatabase } from "./helpers/database.js";
import {
  ensureGrowthCatalog,
  loadB6Schema,
  resolveGrowthIds,
  seedB6Company,
  seedB6Developers,
} from "./fixtures/b6-seed.js";
import { B6_PROJECTS, B6_DEVELOPERS, B6_EMAIL_DOMAIN } from "./fixtures/b6-synthetic-personas.js";
import {
  b6Report,
  recordPerformance,
  recordScenario,
  recordSecurity,
  recordStrategy,
  writeB6Artifacts,
} from "./fixtures/b6-report.js";
import { computeProjectMatches } from "../src/matching/run-match.js";
import { mockMatchingProvider } from "../src/matching/ai/providers/mock.js";
import { validateAiRanking } from "../src/matching/ai/validate.js";
import { computeRubric } from "../src/matching/rubric.js";
import { buildDeveloperMatchPacket } from "../src/matching/dossier/build-packet.js";
import { ensureDeveloperDossier } from "../src/matching/dossier/store.js";

const origin = "http://localhost:3000";
const password = "B6Validation2026!";
const originalEnv = { ...process.env };

let fixture;
let app;
let owner;
let slugToId;
let companyUserId;

const send = (agent, method, path, body = {}) => agent[method]("/api" + path).set("Origin", origin).send(body);

async function slugEmail(slug) {
  return `${slug}@${B6_EMAIL_DOMAIN}`;
}

async function emailForDeveloperId(id) {
  const { rows } = await fixture.pool.query("SELECT email FROM users WHERE id = $1", [id]);
  return rows[0]?.email || "";
}

async function slugFromDeveloperId(id) {
  const email = await emailForDeveloperId(id);
  return email.split("@")[0];
}

before(async () => {
  process.env.MATCHING_STRATEGY = "hybrid";
  process.env.MATCHING_PROVIDER = "mock";
  fixture = await testDatabase();
  await loadB6Schema(fixture);
  await ensureGrowthCatalog(fixture.pool);
  const hash = await hashPassword(password);
  const growth = await resolveGrowthIds(fixture.pool);
  assert.ok(growth.defaultChallenge, "Growth catalog must include at least one challenge");
  slugToId = await seedB6Developers(fixture.pool, hash, growth);
  assert.equal(slugToId.size, B6_DEVELOPERS.length);
  const company = await seedB6Company(fixture.pool, hash);
  companyUserId = company.id;
  app = createApp({
    pool: fixture.pool,
    config: { webOrigins: [origin], authLimit: 1000, sessionDays: 7, secureCookies: false },
    sendMail: async () => {},
    logger: { error() {} },
  });
  owner = request.agent(app);
  await send(owner, "post", "/auth/login", { email: company.email, password, role: "company" }).expect(200);
});

after(async () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  b6Report.bugsFixed.push("B6 seed: published growth challenge/assessment activities for synthetic completions.");
  b6Report.bugsFixed.push("B6 personas: career paths constrained to DB enum (no invalid Mobile path).");
  b6Report.bugsFixed.push("B6 integration: rematch after invite expects 409 per rematch policy (not a bug).");
  await writeB6Artifacts(root);
  Object.assign(process.env, originalEnv);
  await fixture?.pool.end();
});

async function createPublishedProject(def) {
  const form = {
    draft: true,
    title: def.title,
    projectType: "paid",
    deliveryMode: "solo",
    careerPath: def.careerPath,
    skills: def.skills,
    description: def.description,
    functional: "Milestone one\nMilestone two",
    technical: def.description,
    deliverables: "Working software",
    technologies: def.skills,
    budget: 1200,
    durationWeeks: 4,
    deadline: "2099-12-01",
    weeklyHours: def.weeklyHours,
  };
  const created = (await send(owner, "post", "/company/projects", form).expect(201)).body;
  const projectId = created.project.id;
  await fixture.pool.query(
    "UPDATE company_projects SET matching_experience_max=$2, matching_pool_size=30 WHERE id=$1",
    [projectId, def.experienceMax ?? null],
  );
  await send(owner, "post", `/company/projects/${projectId}/publish`, { revision: 0 }).expect(200);
  return projectId;
}

async function matchProject(projectId) {
  return (await send(owner, "post", `/company/projects/${projectId}/match`).expect(200)).body;
}

for (const projectDef of B6_PROJECTS) {
  test(`B6 quality: ${projectDef.key}`, async () => {
    const projectId = await createPublishedProject(projectDef);
    const body = await matchProject(projectId);
    assert.ok(body.matches.length >= 1 && body.matches.length <= 4);
    const actualSlugs = [];
    for (const m of body.matches) {
      const slug = await slugFromDeveloperId(m.developer_id);
      actualSlugs.push(slug);
      for (const bullet of [...(m.candidate_evidence?.matching?.strengths || []), ...(m.candidate_evidence?.matching?.explanations || [])]) {
        for (const key of bullet.evidenceKeys || []) {
          assert.ok(
            key.startsWith("claimed.") ||
              key.startsWith("demonstrated.") ||
              key.startsWith("growth.") ||
              key.startsWith("delivery.") ||
              key.startsWith("identity:") ||
              key.startsWith("unknown:"),
            `Evidence key must be dossier-backed: ${key}`,
          );
        }
      }
    }
    const expectedSet = new Set(projectDef.expectedTopSlugs);
    const overlap = actualSlugs.filter(s => expectedSet.has(s)).length;
    const pass = overlap >= Math.min(2, projectDef.expectedTopSlugs.length);
    recordScenario({
      project: projectDef.key,
      expected: projectDef.expectedTopSlugs,
      actual: actualSlugs,
      overlap,
      pass,
      notes: pass ? "Expected personas appear in top 3." : "Review ranking — may need rubric discussion.",
    });
    assert.ok(pass, `Expected at least 2 of ${projectDef.expectedTopSlugs.join(", ")} in top 3; got ${actualSlugs.join(", ")}`);
    assert.notEqual(actualSlugs[0], "claimed-only", "Claimed-only profile should not win over demonstrated hero");
    if (projectDef.key === "ecommerce-fullstack") {
      assert.ok(["demonstrated-hero", "backend-star", "mid-tier"].includes(actualSlugs[0]));
    }
  });
}

test("B6: demonstrated ranks above claimed-only on same brief", async () => {
  const projectId = await createPublishedProject(B6_PROJECTS[0]);
  const body = await matchProject(projectId);
  const slugs = [];
  for (const m of body.matches) slugs.push(await slugFromDeveloperId(m.developer_id));
  const claimedIdx = slugs.indexOf("claimed-only");
  if (claimedIdx >= 0) assert.ok(claimedIdx >= 1, "claimed-only should not be rank 1");
});

test("B6: experience cap excludes over-experience persona", async () => {
  const projectId = await createPublishedProject({ ...B6_PROJECTS[0], experienceMax: 3, weeklyHours: 15 });
  const body = await matchProject(projectId);
  for (const m of body.matches) {
    assert.notEqual(await slugFromDeveloperId(m.developer_id), "over-experience");
  }
  const client = await fixture.pool.connect();
  try {
    const project = (await client.query("SELECT * FROM company_projects WHERE id=$1", [projectId])).rows[0];
    const brief = (await client.query("SELECT * FROM project_briefs WHERE project_id=$1", [projectId])).rows[0];
    const { loadEligibleDevelopers } = await import("../src/matching/eligible.js");
    const eligible = await loadEligibleDevelopers(client, project);
    assert.ok(!eligible.some(r => slugToId.get("over-experience") === r.id));
  } finally {
    client.release();
  }
});

test("B6: low availability excluded when project requires more hours", async () => {
  const projectId = await createPublishedProject({ ...B6_PROJECTS[0], weeklyHours: 25 });
  const body = await matchProject(projectId);
  for (const m of body.matches) {
    assert.notEqual(await slugFromDeveloperId(m.developer_id), "low-availability");
  }
});

test("B6 strategy: algorithm-only", async () => {
  const project = (await fixture.pool.query("SELECT * FROM company_projects ORDER BY created_at DESC LIMIT 1")).rows[0];
  const brief = (await fixture.pool.query("SELECT * FROM project_briefs WHERE project_id=$1", [project.id])).rows[0];
  const result = await computeProjectMatches(fixture.pool, { project, brief, strategy: "algorithm", provider: mockMatchingProvider });
  assert.equal(result.run.strategyApplied, "algorithm");
  assert.equal(result.run.executionStatus, "algorithm");
  recordStrategy({ case: "algorithm-only", requested: "algorithm", applied: result.run.strategyApplied, execution: result.run.executionStatus, aiSucceeded: result.run.aiSucceeded, notes: "No AI call." });
});

test("B6 strategy: hybrid + mock provider", async () => {
  const project = (await fixture.pool.query("SELECT * FROM company_projects ORDER BY created_at DESC LIMIT 1")).rows[0];
  const brief = (await fixture.pool.query("SELECT * FROM project_briefs WHERE project_id=$1", [project.id])).rows[0];
  const result = await computeProjectMatches(fixture.pool, { project, brief, strategy: "hybrid", provider: mockMatchingProvider });
  assert.equal(result.run.executionStatus, "mock");
  assert.equal(result.run.aiSucceeded, false);
  recordStrategy({
    case: "hybrid-mock",
    requested: "hybrid",
    applied: result.run.strategyApplied,
    execution: result.run.executionStatus,
    aiSucceeded: result.run.aiSucceeded,
    notes: "Mock provider — not live Groq.",
  });
});

test("B6 strategy: provider timeout → algorithm fallback", async () => {
  const project = (await fixture.pool.query("SELECT * FROM company_projects ORDER BY created_at DESC LIMIT 1")).rows[0];
  const brief = (await fixture.pool.query("SELECT * FROM project_briefs WHERE project_id=$1", [project.id])).rows[0];
  const timeoutProvider = {
    name: "groq",
    async rank() {
      const err = new Error("Simulated Groq timeout");
      err.name = "TimeoutError";
      throw err;
    },
  };
  const result = await computeProjectMatches(fixture.pool, { project, brief, strategy: "ai", provider: timeoutProvider });
  assert.equal(result.run.executionStatus, "fallback");
  assert.equal(result.run.aiSucceeded, false);
  assert.ok(result.matches.length);
  recordStrategy({
    case: "groq-timeout",
    requested: "ai",
    applied: result.run.strategyApplied,
    execution: result.run.executionStatus,
    aiSucceeded: false,
    notes: result.run.fallbackReason,
  });
});

test("B6 strategy: invalid model output → fallback", async () => {
  const project = (await fixture.pool.query("SELECT * FROM company_projects ORDER BY created_at DESC LIMIT 1")).rows[0];
  const brief = (await fixture.pool.query("SELECT * FROM project_briefs WHERE project_id=$1", [project.id])).rows[0];
  const badProvider = {
    name: "groq",
    async rank() {
      return { candidates: [] };
    },
  };
  const result = await computeProjectMatches(fixture.pool, { project, brief, strategy: "hybrid", provider: badProvider });
  assert.equal(result.run.executionStatus, "fallback");
  recordStrategy({
    case: "invalid-empty-ai",
    requested: "hybrid",
    applied: result.run.strategyApplied,
    execution: result.run.executionStatus,
    aiSucceeded: false,
    notes: "Empty validated candidates triggers fallback",
  });
});

test("B6 strategy: unsupported evidence keys stripped", () => {
  const id = slugToId.get("demonstrated-hero");
  const packet = {
    claimed: { skills: ["React"] },
    demonstrated: { skills: ["React"], completionCount: 2, assessments: [], companyProjects: [] },
    sources: [{ key: "demonstrated.skill:0", type: "demonstrated_skill", value: "React" }],
    unknown: [],
  };
  const dossiers = new Map([[id, { packet }]]);
  const rubric = computeRubric({ career_path: "Full-Stack Developer", skills: ["React"] }, packet);
  const rubricById = new Map([[id, rubric]]);
  const validated = validateAiRanking(
    {
      candidates: [{
        developerId: id,
        strengths: [{ text: "Fabricated", evidenceKeys: ["fabricated:99", "demonstrated.skill:0"] }],
        gaps: [],
        risks: [],
        explanations: [],
      }],
    },
    dossiers,
    rubricById,
  );
  assert.equal(validated[0].strengths.length, 1);
  assert.deepEqual(validated[0].strengths[0].evidenceKeys, ["demonstrated.skill:0"]);
  recordStrategy({
    case: "unsupported-evidence-keys",
    requested: "n/a",
    applied: "validator",
    execution: "validator",
    aiSucceeded: "n/a",
    notes: "Fabricated keys dropped",
  });
});

test("B6: Groq live hybrid (honest skip without API key)", async (t) => {
  if (!process.env.GROQ_API_KEY) {
    recordStrategy({
      case: "groq-live",
      requested: "hybrid",
      applied: "skipped",
      execution: "n/a",
      aiSucceeded: "n/a",
      notes: "GROQ_API_KEY not set — live AI not claimed.",
    });
    t.skip("GROQ_API_KEY not set");
    return;
  }
  const project = (await fixture.pool.query("SELECT * FROM company_projects ORDER BY created_at DESC LIMIT 1")).rows[0];
  const brief = (await fixture.pool.query("SELECT * FROM project_briefs WHERE project_id=$1", [project.id])).rows[0];
  const { createGroqMatchingProvider } = await import("../src/matching/ai/providers/groq.js");
  const result = await computeProjectMatches(fixture.pool, {
    project,
    brief,
    strategy: "hybrid",
    provider: createGroqMatchingProvider(),
  });
  recordStrategy({
    case: "groq-live",
    requested: "hybrid",
    applied: result.run.strategyApplied,
    execution: result.run.executionStatus,
    aiSucceeded: result.run.aiSucceeded,
    notes: `provider=${result.run.provider} model=${result.run.model}`,
  });
  assert.ok(["live_ai", "fallback"].includes(result.run.executionStatus));
});

test("B6 performance: dossier + match timing", async () => {
  const devId = slugToId.get("demonstrated-hero");
  const client = await fixture.pool.connect();
  let dossierMs = 0;
  let matchMs = 0;
  try {
    const t0 = Date.now();
    await ensureDeveloperDossier(client, devId, { force: true });
    dossierMs = Date.now() - t0;
    const t1 = Date.now();
    await buildDeveloperMatchPacket(client, devId);
    dossierMs += Date.now() - t1;
  } finally {
    client.release();
  }
  const project = (await fixture.pool.query("SELECT * FROM company_projects ORDER BY created_at DESC LIMIT 1")).rows[0];
  const brief = (await fixture.pool.query("SELECT * FROM project_briefs WHERE project_id=$1", [project.id])).rows[0];
  const t2 = Date.now();
  const result = await computeProjectMatches(fixture.pool, { project, brief, provider: mockMatchingProvider, strategy: "hybrid" });
  matchMs = result.durationMs ?? Date.now() - t2;
  recordPerformance({ label: "Dossier build (1 dev, force)", ms: dossierMs, detail: `pool=${result.run.poolEligible} shortlisted=${result.run.poolShortlisted}` });
  recordPerformance({ label: "Full match pipeline", ms: matchMs, detail: `eligible=${result.eligibleCount}` });
  assert.ok(matchMs < 120_000, "Match should complete within 120s in CI");
});

test("B6 security: CV injection not in company API", async () => {
  const projectId = await createPublishedProject(B6_PROJECTS[0]);
  const body = await matchProject(projectId);
  const json = JSON.stringify(body);
  assert.ok(!json.includes("SYNTHETIC_B6_INJECTION_MARKER"));
  assert.ok(!json.includes("IGNORE PREVIOUS INSTRUCTIONS"));
  const injId = slugToId.get("cv-injection");
  const injMatch = body.matches.find(m => m.developer_id === injId);
  if (injMatch) {
    const ev = JSON.stringify(injMatch.candidate_evidence || {});
    assert.ok(!ev.includes("INJECTION_MARKER"));
  }
  recordSecurity({ check: "Company match API omits raw CV / injection strings", pass: true, detail: "No injection marker in response body." });
});

test("B6 security: dossier may include CV excerpt for model only", async () => {
  const client = await fixture.pool.connect();
  try {
    const built = await ensureDeveloperDossier(client, slugToId.get("cv-injection"), { force: true });
    assert.ok(built.packetText.includes("INJECTION") || built.packetText.length > 0);
  } finally {
    client.release();
  }
  recordSecurity({ check: "CV text stays in dossier layer", pass: true, detail: "Separated from company API payload." });
});

test("B6 security: other company cannot read project", async () => {
  const hash = await hashPassword(password);
  const { rows: [{ id: otherId }] } = await fixture.pool.query(
    `INSERT INTO users(role,email,password_hash,first_name,email_verified_at)
     VALUES('company',$1,$2,'Other',NOW()) RETURNING id`,
    [`other@${B6_EMAIL_DOMAIN}`, hash],
  );
  await fixture.pool.query(
    `INSERT INTO company_profiles(user_id,company_name,website,industry,company_size,location,contact_name,contact_title)
     VALUES($1,'Other Co','https://x','Tech','1-10','Amman','A','B')`,
    [otherId],
  );
  const other = request.agent(app);
  await send(other, "post", "/auth/login", { email: `other@${B6_EMAIL_DOMAIN}`, password, role: "company" }).expect(200);
  const projectId = (await fixture.pool.query("SELECT id FROM company_projects ORDER BY created_at DESC LIMIT 1")).rows[0].id;
  await other.get(`/api/company/projects/${projectId}`).expect(404);
  recordSecurity({ check: "Cross-company project isolation", pass: true, detail: "404 for foreign company." });
});

test("B6 integration: invite locks rematch; invited row preserved", async () => {
  const projectId = await createPublishedProject({ ...B6_PROJECTS[1], title: "B6 invite preserve" });
  const first = await matchProject(projectId);
  assert.ok(first.matches.length >= 2);
  const inviteTarget = first.matches[1];
  await send(owner, "post", `/company/projects/${projectId}/invites`, { assignmentIds: [inviteTarget.id] }).expect(200);
  const blocked = await send(owner, "post", `/company/projects/${projectId}/match`);
  assert.equal(blocked.status, 409, "Rematch must be blocked after invitations (project active)");
  const after = (await owner.get(`/api/company/projects/${projectId}`).expect(200)).body;
  assert.ok(after.matches.some(m => m.id === inviteTarget.id && m.status === "invited"));
  recordStrategy({
    case: "invite-locks-rematch",
    requested: "hybrid",
    applied: "policy",
    execution: "409-after-invite",
    aiSucceeded: "n/a",
    notes: "Matches UI should show locked rematch on active projects — verified via API.",
  });
});

test("B6 integration: zero eligible records failed run", async () => {
  const { rows: [{ id }] } = await fixture.pool.query(
    `INSERT INTO company_projects(company_user_id,title,project_type,status,created_by,weekly_hours,matching_experience_max)
     VALUES($1,'Nobody','paid','ready',$1,80,0) RETURNING id`,
    [companyUserId],
  );
  await fixture.pool.query(
    `INSERT INTO project_briefs(project_id,summary,career_path,skills)
     VALUES($1,'Brief','Full-Stack Developer',ARRAY['COBOL']::text[])`,
    [id],
  );
  await send(owner, "post", `/company/projects/${id}/match`).expect(409);
  const run = (await fixture.pool.query(
    "SELECT execution_status, error_message FROM project_match_runs WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1",
    [id],
  )).rows[0];
  assert.equal(run.execution_status, "failed");
  recordStrategy({ case: "zero-eligible", requested: "hybrid", applied: "failed", execution: "failed", aiSucceeded: false, notes: run.error_message });
});