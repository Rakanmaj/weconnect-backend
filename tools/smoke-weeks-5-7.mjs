#!/usr/bin/env node
/**
 * Smoke: migrate-facing features — top-4 match, admin ops, talent, suggestions, evidence inline.
 * Usage: API_BASE=http://127.0.0.1:4000 node tools/smoke-weeks-5-7.mjs
 */
const api = process.env.API_BASE || "http://127.0.0.1:4000";
const origin = process.env.WEB_ORIGIN || "http://localhost:3000";
const password = process.env.E2E_PASSWORD || "WeConnect2026!";

const accounts = {
  company: process.env.E2E_COMPANY_EMAIL || "sarah@techflow.example.com",
  developer: process.env.E2E_DEV_EMAIL || "ahmad.ali@example.com",
  admin: process.env.E2E_ADMIN_EMAIL || "admin@weconnect.io",
};

const results = [];

function log(ok, label, detail = "") {
  results.push({ ok, label, detail });
  const mark = ok ? "✓" : "✗";
  console.log(`${mark} ${label}${detail ? ` — ${detail}` : ""}`);
}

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
  if (!res.ok) throw new Error(`Login ${role} ${email}: ${res.status} ${await res.text()}`);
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
  return { ok: res.ok, status: res.status, data, text };
}

async function main() {
  // Health
  try {
    const health = await fetch(`${api}/api/health`);
    const body = await health.json();
    log(health.ok && body.database === "connected", "API health", JSON.stringify(body));
  } catch (err) {
    log(false, "API health", err.message);
    console.error("\nStart backend: cd weconnect-backend && npm run dev");
    process.exit(1);
  }

  // Admin operations
  try {
    const admin = await jarLogin("admin", accounts.admin);
    const dash = await apiCall(admin, "GET", "/admin/operations/dashboard");
    log(dash.ok, "Admin dashboard", `developers=${dash.data?.metrics?.developers}`);
    const projects = await apiCall(admin, "GET", "/admin/operations/projects");
    log(projects.ok && Array.isArray(projects.data?.items), "Admin projects list", `count=${projects.data?.items?.length ?? 0}`);
    if (projects.data?.items?.[0]?.id) {
      const detail = await apiCall(admin, "GET", `/admin/operations/projects/${projects.data.items[0].id}`);
      log(detail.ok && detail.data?.project?.id, "Admin project detail", detail.data?.project?.title);
    }
  } catch (err) {
    log(false, "Admin operations", err.message);
  }

  // Company: list projects, match or use existing, top 4
  try {
    const company = await jarLogin("company", accounts.company);
    const list = await apiCall(company, "GET", "/company/projects");
    log(list.ok, "Company projects list", `count=${list.data?.items?.length ?? list.data?.projects?.length ?? "?"}`);

    const items = list.data?.items || list.data?.projects || [];
    let project = items.find(p => ["ready", "matched"].includes(p.status) || p.status === "active");
    if (!project && items.length) project = items[0];

    if (project) {
      let view = await apiCall(company, "GET", `/company/projects/${project.id}`);
      let matches = view.data?.matches?.filter(m => m.rank) || [];
      if (project.status === "ready" && !matches.length) {
        const ran = await apiCall(company, "POST", `/company/projects/${project.id}/match`, {});
        log(ran.ok, "Run matching", `status=${project.status}`);
        view = await apiCall(company, "GET", `/company/projects/${project.id}`);
        matches = view.data?.matches?.filter(m => m.rank) || [];
      }
      const top = matches.sort((a, b) => a.rank - b.rank);
      log(top.length >= 1 && top.length <= 4, "Top matches count (1–4)", `got ${top.length}`);
      if (top[0]?.developer_id) {
        const talent = await apiCall(company, "GET", `/company/talent/${top[0].developer_id}?projectId=${project.id}`);
        const devProfile = talent.data?.developer || talent.data?.profile;
        log(talent.ok && devProfile?.name, "Company talent profile", devProfile?.name);
      }
    } else {
      log(false, "Company match smoke", "no projects found — run db:seed-presentation");
    }
  } catch (err) {
    log(false, "Company match smoke", err.message);
  }

  // Developer profile suggestions
  try {
    const dev = await jarLogin("developer", accounts.developer);
    const list = await apiCall(dev, "GET", "/profile/suggestions");
    log(list.ok, "List profile suggestions", `pending=${list.data?.items?.filter(i => i.status === "pending").length ?? 0}`);
    const gen = await apiCall(dev, "POST", "/profile/suggestions/generate", {});
    if (gen.status === 409) {
      log(true, "Generate suggestions", "409 — dossier not ready (expected for some accounts)");
    } else {
      log(gen.ok, "Generate suggestions", `created=${gen.data?.items?.length ?? 0}`);
    }
    const perf = await apiCall(dev, "GET", "/developer/performance");
    log(perf.ok, "Developer performance (portfolio)", `reviewed=${perf.data?.metrics?.reviewed}`);
  } catch (err) {
    log(false, "Developer suggestions", err.message);
  }

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    failed.forEach(r => console.error(`  FAIL: ${r.label} ${r.detail}`));
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});