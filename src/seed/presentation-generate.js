import { ADMIN_ACCOUNT, BASE_COMPANIES, BASE_DEVELOPERS, DEFAULT_PASSWORD_HINT } from "./presentation-fixtures.js";

export { DEFAULT_PASSWORD_HINT, ADMIN_ACCOUNT };

const PATHS = ["Frontend Developer", "Backend Developer", "Full-Stack Developer"];

const FIRST_NAMES = [
  "Ahmad", "Sara", "Omar", "Lina", "Hana", "Tariq", "Rana", "Nadia", "Youssef", "Karim",
  "Leila", "Noor", "Rami", "Mira", "Khalid", "Yasmin", "Fadi", "Dina", "Ziad", "Maya",
  "Hassan", "Layla", "Ibrahim", "Mona", "Samir", "Rania", "Bilal", "Joumana", "Walid", "Salma",
  "Elias", "Nour", "Marwan", "Hiba", "Adnan", "Ruba", "Fares", "Mariam", "Anas", "Jana",
  "Rayan", "Lama", "Tamer", "Dana", "Kareem", "Sima", "Malek", "Reem", "Issam", "Yara",
];

const LAST_NAMES = [
  "Ali", "Hassan", "Khalid", "Faraj", "Mousa", "Salem", "Khalil", "Saleh", "Haddad", "Nasser",
  "Masri", "Khatib", "Omar", "Qasem", "Haddad", "Najjar", "Awad", "Shammout", "Barakat", "Darwish",
  "Hamdan", "Issa", "Jaber", "Kanaan", "Mansour", "Qudsi", "Rahman", "Sabbagh", "Touma", "Yassin",
  "Zein", "Abboud", "Bishara", "Fakhouri", "Ghannam", "Hourani", "Karam", "Lutfi", "Matar", "Nabulsi",
];

const CITIES = [
  "Amman, Jordan", "Dubai, UAE", "Riyadh, Saudi Arabia", "Cairo, Egypt", "Beirut, Lebanon",
  "Manama, Bahrain", "Doha, Qatar", "Kuwait City, Kuwait", "Alexandria, Egypt", "Muscat, Oman",
  "Ramallah, Palestine", "Irbid, Jordan", "Jeddah, Saudi Arabia", "Sharjah, UAE", "Tripoli, Lebanon",
];

const UNIVERSITIES = [
  "University of Jordan", "King Saud University", "Cairo University", "American University of Beirut",
  "Jordan University of Science and Technology", "Alexandria University", "KAUST", "UAE University",
  "Birzeit University", "German Jordanian University",
];

const SECTORS = [
  "fintech onboarding", "e-commerce checkout", "healthcare scheduling", "logistics tracking",
  "HR self-service", "customer support tooling", "subscription billing", "marketplace listings",
  "compliance reporting", "mobile-first retail", "EdTech cohorts", "real-estate CRM",
];

const COMPANY_BLUEPRINTS = [
  { slug: "cloudscale", name: "CloudScale MENA", industry: "Cloud & Infrastructure", size: "50-200", country: "UAE", reg: "AE-902341" },
  { slug: "mediapulse", name: "MediaPulse Digital", industry: "Media & Streaming", size: "11-50", country: "Lebanon", reg: "LB-118902" },
  { slug: "harborpay", name: "HarborPay", industry: "Payments", size: "11-50", country: "Bahrain", reg: "BH-445221" },
  { slug: "greenroute", name: "GreenRoute Logistics", industry: "Supply Chain", size: "200-500", country: "Saudi Arabia", reg: "SA-661044" },
  { slug: "edunova", name: "EduNova Labs", industry: "Education Technology", size: "50-200", country: "Jordan", reg: "JO-882901" },
  { slug: "civicdata", name: "CivicData Systems", industry: "GovTech", size: "1-10", country: "Qatar", reg: "QA-331188" },
  { slug: "welltrack", name: "WellTrack Health", industry: "Healthcare", size: "50-200", country: "Egypt", reg: "EG-552901" },
];

const PROJECT_LIBRARY = [
  { title: "Partner Portal Redesign", path: "Frontend Developer", type: "paid", skills: ["React", "TypeScript", "CSS"], difficulty: "Intermediate" },
  { title: "Billing Webhook Service", path: "Backend Developer", type: "paid", skills: ["Node.js", "PostgreSQL", "REST APIs"], difficulty: "Advanced" },
  { title: "Mobile Checkout Experiment", path: "Full-Stack Developer", type: "training", skills: ["React", "Node.js"], difficulty: "Intermediate" },
  { title: "Compliance Export Pipeline", path: "Backend Developer", type: "paid", skills: ["Node.js", "PostgreSQL"], difficulty: "Advanced" },
  { title: "Executive KPI Dashboard", path: "Frontend Developer", type: "paid", skills: ["React", "TypeScript", "JavaScript"], difficulty: "Intermediate" },
  { title: "Vendor Onboarding Workflow", path: "Full-Stack Developer", type: "hiring", skills: ["React", "Node.js", "PostgreSQL"], difficulty: "Intermediate" },
  { title: "Catalog Search Microservice", path: "Backend Developer", type: "training", skills: ["Node.js", "PostgreSQL", "REST APIs"], difficulty: "Intermediate" },
  { title: "Design System Migration", path: "Frontend Developer", type: "training", skills: ["React", "CSS", "TypeScript"], difficulty: "Beginner" },
  { title: "Shipment Status Portal", path: "Full-Stack Developer", type: "paid", skills: ["React", "Node.js", "PostgreSQL"], difficulty: "Intermediate" },
  { title: "Student Progress Tracker", path: "Full-Stack Developer", type: "training", skills: ["React", "JavaScript", "Node.js"], difficulty: "Beginner" },
  { title: "Appointment Booking API", path: "Backend Developer", type: "paid", skills: ["Node.js", "REST APIs", "PostgreSQL"], difficulty: "Intermediate" },
  { title: "Marketing Site Performance Sprint", path: "Frontend Developer", type: "paid", skills: ["React", "CSS", "JavaScript"], difficulty: "Advanced" },
  { title: "Identity Federation Spike", path: "Backend Developer", type: "hiring", skills: ["Node.js", "REST APIs"], difficulty: "Advanced" },
  { title: "Subscription Admin Console", path: "Full-Stack Developer", type: "paid", skills: ["React", "TypeScript", "Node.js", "PostgreSQL"], difficulty: "Advanced" },
  { title: "Content Moderation Queue", path: "Full-Stack Developer", type: "training", skills: ["React", "Node.js"], difficulty: "Intermediate" },
  { title: "Warehouse Pick-list UI", path: "Frontend Developer", type: "paid", skills: ["React", "TypeScript"], difficulty: "Intermediate" },
  { title: "Open Banking Sandbox", path: "Backend Developer", type: "hiring", skills: ["Node.js", "PostgreSQL"], difficulty: "Advanced" },
  { title: "Loyalty Rewards Module", path: "Full-Stack Developer", type: "paid", skills: ["React", "Node.js", "PostgreSQL"], difficulty: "Intermediate" },
  { title: "Clinical Intake Forms", path: "Frontend Developer", type: "training", skills: ["React", "CSS", "TypeScript"], difficulty: "Intermediate" },
  { title: "Data Migration Toolkit", path: "Backend Developer", type: "training", skills: ["PostgreSQL", "Node.js", "JavaScript"], difficulty: "Advanced" },
];

const STATUSES = ["draft", "ready", "ready", "ready", "matched", "draft", "ready"];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function pickN(rng, list, n) {
  const copy = [...list];
  const out = [];
  while (out.length < n && copy.length) {
    const i = Math.floor(rng() * copy.length);
    out.push(copy.splice(i, 1)[0]);
  }
  return out;
}

function slugify(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function assessmentForPath(careerPath) {
  if (careerPath === "Frontend Developer") return "frontend-assessment";
  if (careerPath === "Backend Developer") return "backend-assessment";
  return "full-stack-assessment";
}

function growthForPath(careerPath, years, rng) {
  const assessmentSlug = assessmentForPath(careerPath);
  const score = 72 + Math.floor(rng() * 22) + Math.min(years, 8);
  if (careerPath === "Frontend Developer") {
    return {
      challengeSkills: ["react", "javascript"],
      challengeRounds: [2 + (years > 3 ? 1 : 0), 2],
      assessmentSlug,
      assessmentScore: Math.min(score, 98),
    };
  }
  if (careerPath === "Backend Developer") {
    return {
      challengeSkills: ["node", "postgresql", "javascript"],
      challengeRounds: [2 + (years > 4 ? 1 : 0), 2, 1],
      assessmentSlug,
      assessmentScore: Math.min(score, 98),
    };
  }
  const depth = years > 5 ? 3 : 2;
  return {
    challengeSkills: pickN(rng, ["react", "javascript", "node", "postgresql"], depth),
    challengeRounds: Array.from({ length: depth }, (_, i) => 2 + (i === 0 && years > 3 ? 1 : 0)),
    assessmentSlug,
    assessmentScore: Math.min(score, 98),
  };
}

function skillsForPath(careerPath, rng) {
  if (careerPath === "Frontend Developer") {
    return pickN(rng, ["React", "TypeScript", "CSS", "JavaScript"], 3 + Math.floor(rng() * 2));
  }
  if (careerPath === "Backend Developer") {
    return pickN(rng, ["Node.js", "PostgreSQL", "REST APIs", "JavaScript"], 3 + Math.floor(rng() * 2));
  }
  return [...new Set([...pickN(rng, ["React", "TypeScript", "Node.js"], 3), ...pickN(rng, ["PostgreSQL", "REST APIs", "JavaScript"], 2)])].slice(0, 6);
}

function buildCv({ firstName, lastName, careerPath, years, skills, rng }) {
  const sector = pick(rng, SECTORS);
  const prior = pick(rng, ["product studio", "regional SaaS", "systems integrator", "startup delivery team", "enterprise IT"]);
  return (
    `${firstName} ${lastName} — ${careerPath}. ` +
    `${years} years building ${sector} at a ${prior}. ` +
    `Strengths: ${skills.slice(0, 4).join(", ")}. ` +
    `Recent work: API hardening, dashboard rollout, and PostgreSQL-backed services with measurable SLA improvements.`
  );
}

function buildBio({ firstName, careerPath, years, location }) {
  const angle =
    careerPath === "Frontend Developer"
      ? "interface quality and design-system consistency"
      : careerPath === "Backend Developer"
        ? "data modeling and dependable APIs"
        : "end-to-end delivery across React and Node";
  return `${firstName} is a ${careerPath.toLowerCase()} based in ${location} with ${years} years focusing on ${angle}. Comfortable in bilingual product teams across the GCC and Levant.`;
}

function generateCompanies(rng, targetCount, matchReadyLimit) {
  const companies = [...BASE_COMPANIES];
  const ownerFirst = ["Maha", "Zain", "Rawan", "Bassam", "Hind", "Talal", "Suzan"];
  let bpIndex = 0;
  while (companies.length < targetCount && bpIndex < COMPANY_BLUEPRINTS.length) {
    const bp = COMPANY_BLUEPRINTS[bpIndex++];
    const first = pick(rng, ownerFirst);
    const last = pick(rng, LAST_NAMES);
    const city = pick(rng, CITIES);
    companies.push({
      email: `owner@${bp.slug}.example.com`,
      firstName: first,
      lastName: last,
      profile: {
        company_name: bp.name,
        website: `https://${bp.slug}.example.com`,
        industry: bp.industry,
        company_size: bp.size,
        location: city,
        contact_name: `${first} ${last}`,
        contact_title: pick(rng, ["CEO", "CTO", "VP Engineering", "Head of Product"]),
        about:
          `${bp.name} delivers ${bp.industry.toLowerCase()} solutions for regional operators. ` +
          `Engineering favors pragmatic releases, audited data flows, and partner-ready documentation.`,
        registration_number: bp.reg,
        registration_country: bp.country,
      },
      team: [
        {
          email: `admin@${bp.slug}.example.com`,
          firstName: pick(rng, FIRST_NAMES),
          lastName: pick(rng, LAST_NAMES),
          name: "",
          role: "Admin",
        },
        ...(rng() > 0.4
          ? [
              {
                email: `recruiter@${bp.slug}.example.com`,
                firstName: pick(rng, FIRST_NAMES),
                lastName: pick(rng, LAST_NAMES),
                name: "",
                role: "Recruiter",
              },
            ]
          : []),
      ].map(m => ({ ...m, name: m.name || `${m.firstName} ${m.lastName}` })),
      projects: [],
    });
  }
  return { companies, matchReadyLimit };
}

function assignProjects(companies, rng, targetProjectCount, matchReadyLimit) {
  let readyMarked = 0;
  let libIndex = 0;
  const existingTitles = new Set();
  for (const c of companies) {
    for (const p of c.projects ?? []) existingTitles.add(p.title);
  }

  let total = existingTitles.size;
  let companyIdx = 0;
  while (total < targetProjectCount) {
    const company = companies[companyIdx % companies.length];
    company.projects ??= [];
    const template = PROJECT_LIBRARY[libIndex % PROJECT_LIBRARY.length];
    libIndex++;
    const title = `${template.title} — ${company.profile.company_name.split(" ")[0]}`;
    if (existingTitles.has(title)) {
      companyIdx++;
      continue;
    }
    existingTitles.add(title);
    const status = pick(rng, STATUSES);
    const runMatch = status === "ready" && readyMarked < matchReadyLimit;
    if (runMatch) readyMarked++;
    company.projects.push({
      key: slugify(title),
      title,
      project_type: template.type,
      status,
      weekly_hours: 12 + Math.floor(rng() * 18),
      duration_weeks: 2 + Math.floor(rng() * 4),
      brief: {
        summary: `${template.title} for ${company.profile.company_name}: scoped delivery with clear milestones and review checkpoints.`,
        career_path: template.path,
        skills: template.skills,
        stack: template.skills,
        difficulty: template.difficulty,
        context_text: `Aligned with ${company.profile.industry} priorities. ${company.profile.about.slice(0, 120)}…`,
        functional_requirements: "Role-based flows, audit-friendly actions, and operator feedback loops.",
        technical_requirements: `${template.skills.join(", ")} with documented API contracts and test coverage.`,
        deliverables: "Repository access, README, demo environment, and handover notes",
      },
      runMatch,
    });
    total++;
    companyIdx++;
  }
  return { companies, readyMarked };
}

function generateDevelopers(rng, targetCount) {
  const usedEmails = new Set(BASE_DEVELOPERS.map(d => d.email.toLowerCase()));
  const developers = [...BASE_DEVELOPERS];
  let attempts = 0;
  while (developers.length < targetCount && attempts < targetCount * 4) {
    attempts++;
    const firstName = pick(rng, FIRST_NAMES);
    const lastName = pick(rng, LAST_NAMES);
    const base = `${firstName.toLowerCase()}.${lastName.toLowerCase()}`;
    let email = `${base}@example.com`;
    let suffix = 2;
    while (usedEmails.has(email)) {
      email = `${base}${suffix}@example.com`;
      suffix++;
    }
    usedEmails.add(email);

    const careerPath = pick(rng, PATHS);
    const years = Math.floor(rng() * 11);
    const weekly = 16 + Math.floor(rng() * 24);
    const location = pick(rng, CITIES);
    const skills = skillsForPath(careerPath, rng);
    const verifyRoll = rng();
    const verification = verifyRoll < 0.82 ? "verified" : verifyRoll < 0.94 ? "pending" : "verified";
    const growth = verification === "verified" ? growthForPath(careerPath, years, rng) : null;
    const gh = `https://github.com/${slugify(`${firstName}-${lastName}-${developers.length}`)}`;

    developers.push({
      email,
      firstName,
      lastName,
      career_path: verification === "verified" ? careerPath : "",
      preferred_position: careerPath,
      location,
      phone: "",
      github_url: gh,
      linkedin_url: rng() > 0.35 ? `https://linkedin.com/in/${slugify(firstName + lastName)}` : "",
      portfolio_url: rng() > 0.55 ? `https://${slugify(firstName + lastName)}.dev` : "",
      years_experience: years,
      weekly_hours: weekly,
      skills: verification === "verified" ? skills : skills.slice(0, Math.max(1, skills.length - 2)),
      bio: buildBio({ firstName, careerPath, years, location }),
      education: [
        {
          institution: pick(rng, UNIVERSITIES),
          degree: years > 6 ? "M.Sc." : "B.Sc.",
          field: pick(rng, ["Computer Science", "Software Engineering", "Information Systems"]),
          startYear: String(2012 + Math.floor(rng() * 6)),
          endYear: String(2016 + Math.floor(rng() * 8)),
        },
      ],
      verification,
      growth,
      cvLine: verification === "verified" ? buildCv({ firstName, lastName, careerPath, years, skills, rng }) : null,
    });
  }
  return developers;
}

export function buildPresentationDataset(options = {}) {
  const devCount = Number(options.devCount ?? process.env.PRESENTATION_DEV_COUNT ?? 100);
  const companyCount = Number(options.companyCount ?? process.env.PRESENTATION_COMPANY_COUNT ?? 10);
  const projectCount = Number(options.projectCount ?? process.env.PRESENTATION_PROJECT_COUNT ?? 20);
  const matchReadyLimit = Number(options.matchReadyLimit ?? process.env.PRESENTATION_MATCH_LIMIT ?? 8);
  const seed = Number(options.seed ?? process.env.PRESENTATION_RNG_SEED ?? 20260318);
  const rng = mulberry32(seed);

  const { companies } = generateCompanies(rng, companyCount, matchReadyLimit);
  assignProjects(companies, rng, projectCount, matchReadyLimit);
  const developers = generateDevelopers(rng, devCount);

  return {
    COMPANIES: companies,
    DEVELOPERS: developers,
    meta: { devCount: developers.length, companyCount: companies.length, projectCount, seed, matchReadyLimit },
  };
}