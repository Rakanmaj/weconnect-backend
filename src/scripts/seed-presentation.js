import { getConfig } from "../config.js";
import { createPool } from "../db.js";
import { seedPresentationDatabase } from "../seed/presentation-seed.js";
import { DEFAULT_PASSWORD_HINT } from "../seed/presentation-fixtures.js";
import { buildPresentationDataset } from "../seed/presentation-generate.js";

const dataset = buildPresentationDataset();
const { COMPANIES, DEVELOPERS } = dataset;

const config = getConfig();
const allowed = process.env.ALLOW_PRESENTATION_SEED === "true" || process.env.ALLOW_DEMO_SEED === "true";
if (config.production || !allowed) {
  console.error(
    "Presentation seed is disabled. For a local demo only, set ALLOW_PRESENTATION_SEED=true or ALLOW_DEMO_SEED=true in .env.",
  );
  process.exit(1);
}

const password = process.env.DEMO_PASSWORD || DEFAULT_PASSWORD_HINT;
if (password.length < 8 || password.length > 128) {
  console.error("DEMO_PASSWORD must be 8–128 characters.");
  process.exit(1);
}

const pool = createPool(config.databaseUrl);
try {
  const { stats, catalogLoaded, meta } = await seedPresentationDatabase(pool, { password, dataset });
  const projectTotal = COMPANIES.reduce((n, c) => n + (c.projects?.length ?? 0), 0);
  console.log("Presentation seed complete.");
  console.log(
    JSON.stringify(
      {
        ...stats,
        catalogLoaded,
        developersSeeded: DEVELOPERS.length,
        companiesSeeded: COMPANIES.length,
        projectsDefined: projectTotal,
        meta,
        passwordHint: DEFAULT_PASSWORD_HINT,
      },
      null,
      2,
    ),
  );
  console.log("\nCompany logins (owner + team share DEMO_PASSWORD):");
  for (const c of COMPANIES) {
    console.log(`  • ${c.profile.company_name}: ${c.email}`);
    for (const m of c.team ?? []) console.log(`      ${m.role}: ${m.email}`);
  }
  console.log("\nSample developers:");
  for (const d of DEVELOPERS.filter(x => x.verification === "verified").slice(0, 5)) {
    console.log(`  • ${d.firstName} ${d.lastName} (${d.career_path || d.preferred_position}): ${d.email}`);
  }
  console.log(`\nAll seeded accounts use password: ${password === DEFAULT_PASSWORD_HINT ? DEFAULT_PASSWORD_HINT : "(your DEMO_PASSWORD)"}`);
} catch (error) {
  console.error("Presentation seed failed:", error.message);
  if (error.stack) console.error(error.stack);
  process.exitCode = 1;
} finally {
  await pool.end();
}