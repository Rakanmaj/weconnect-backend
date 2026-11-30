#!/usr/bin/env node
/**
 * Local smoke: company publish → match → invite → dev submit → feedback → evaluation → hire.
 * Usage: API_BASE=http://127.0.0.1:4000 WEB_ORIGIN=http://localhost:3000 node tools/e2e-project-flow.mjs
 */
const api = process.env.API_BASE || "http://127.0.0.1:4000";
const origin = process.env.WEB_ORIGIN || "http://localhost:3000";
const companyEmail = process.env.E2E_COMPANY_EMAIL || "sarah@techflow.example.com";
const devEmail = process.env.E2E_DEV_EMAIL || "ahmad.ali@example.com";
const password = process.env.E2E_PASSWORD || "WeConnect2026!";

async function jarLogin(role, email) {
  const jar = new Map();
  const res = await fetch(`${api}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email, password, role }),
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  for (const line of setCookie) {
    const [pair] = line.split(";");
    const [name, value] = pair.split("=");
    jar.set(name.trim(), value.trim());
  }
  if (!res.ok) throw new Error(`Login ${role} failed: ${res.status} ${await res.text()}`);
  return jar;
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function apiCall(jar, method, path, body) {
  const res = await fetch(`${api}/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      Cookie: cookieHeader(jar),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text}`);
  return data;
}

const rubricScores = {
  codeQuality: 4,
  requirementsUnderstanding: 5,
  communication: 4,
  deadlineAdherence: 4,
  problemSolving: 4,
  independence: 4,
};

async function main() {
  const company = await jarLogin("company", companyEmail);

  const form = {
    draft: true,
    title: `E2E flow ${new Date().toISOString().slice(11, 19)}`,
    projectType: "paid",
    deliveryMode: "solo",
    careerPath: "Full-Stack Developer",
    skills: "React, Node.js",
    description: "End-to-end verification project.",
    functional: "Deliver dashboard MVP",
    technical: "React API client",
    deliverables: "Repo and summary",
    technologies: "React",
    budget: 500,
    durationWeeks: 2,
    deadline: "2099-12-20",
    weeklyHours: 20,
  };

  const created = await apiCall(company, "POST", "/company/projects", form);
  const projectId = created.project.id;
  const milestoneId = created.milestones[0].id;
  console.log("project", projectId);

  await apiCall(company, "POST", `/company/projects/${projectId}/publish`, { revision: created.project.draft_revision });
  const matched = await apiCall(company, "POST", `/company/projects/${projectId}/match`, {});
  if (!matched.matches?.length) throw new Error("No matches returned");
  if (matched.matches.length > 4) throw new Error(`Expected at most 4 matches, got ${matched.matches.length}`);
  console.log("match count", matched.matches.length);
  const match =
    matched.matches.find((m) => m.first_name === "Ahmad") ||
    matched.matches.sort((a, b) => (a.rank || 99) - (b.rank || 99))[0];
  if (!match) throw new Error("No matches returned");
  await apiCall(company, "POST", `/company/projects/${projectId}/invites`, { assignmentIds: [match.id] });
  console.log("match", match.id, "rank", match.rank);

  const talent = await apiCall(company, "GET", `/company/talent/${match.developer_id}?projectId=${projectId}`);
  const assigneeEmail = talent.developer?.email || devEmail;
  const assignee = await jarLogin("developer", assigneeEmail);

  await apiCall(assignee, "POST", `/engagements/${match.id}/accept`, {});
  await apiCall(assignee, "PUT", `/engagements/${match.id}/phases/${milestoneId}`, {
    revision: 0,
    checked: true,
    summary: "E2E automated milestone summary for verification.",
    demoUrl: "https://example.com/demo",
    repositoryUrl: "https://github.com/example/e2e",
  });
  const submitted = await apiCall(assignee, "POST", `/engagements/${match.id}/phases/${milestoneId}`, { revision: 1 });
  console.log("submitted version", submitted.version?.version);

  const delivery = await apiCall(company, "GET", `/company/projects/${projectId}/delivery`);
  const sub = delivery.submissions[0];
  await apiCall(company, "POST", `/company/projects/${projectId}/assignments/${match.id}/feedback`, {
    milestoneId,
    feedback: "Looks good for E2E.",
    accept: true,
    version: sub.version,
  });

  const delivery2 = await apiCall(company, "GET", `/company/projects/${projectId}/delivery`);
  const submissionIds = delivery2.submissions.map((row) => row.version_id || row.id);
  await apiCall(company, "POST", `/company/projects/${projectId}/assignments/${match.id}/evaluation`, {
    rubricVersion: 1,
    scores: rubricScores,
    feedback: "Strong E2E delivery.",
    outcome: "completed",
    submissionIds,
  });

  const hired = await apiCall(company, "POST", `/company/projects/${projectId}/hires`, {
    developerId: match.developer_id,
    salary: 1200,
  });
  console.log("hire done, project status", hired.project.status);
  console.log("OK — full project flow");
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});