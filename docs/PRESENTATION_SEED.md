# Presentation database seed

Loads **realistic local demo data** into your PostgreSQL database (companies, team members, verified developers, growth results, and optional project matches). Safe to re-run: existing passwords are not reset; profiles and briefs are enriched in place.

## Prerequisites

1. Migrations applied (`npm run db:migrate` or `weconnect_weeks_1_4.sql` + marketplace migrations).
2. Growth catalog present (default after Week 3/4 SQL or `npm run db:upgrade-existing`).
3. **Local only** — never enable on production.

## Run

In `weconnect-backend/.env`:

```dotenv
ALLOW_PRESENTATION_SEED=true
# or ALLOW_DEMO_SEED=true
DEMO_PASSWORD=WeConnect2026!
```

Then:

```bash
npm run db:seed-presentation
```

Turn the flag off again after seeding.

## What you get (defaults)

| Kind | Count (default) |
| --- | --- |
| Companies | **10** (TechFlow, Nexus, FinEdge + 7 generated regional firms) |
| Developers | **100** (varied paths, skills, bios, CV text; ~82% verified) |
| Projects | **20** across companies (mix of draft / ready / matched) |
| Matches | Up to **8** ready projects auto-matched (`PRESENTATION_MATCH_LIMIT`) |

Override counts (optional):

```dotenv
PRESENTATION_DEV_COUNT=100
PRESENTATION_COMPANY_COUNT=10
PRESENTATION_PROJECT_COUNT=20
PRESENTATION_MATCH_LIMIT=8
PRESENTATION_RNG_SEED=20260318
```

## Primary logins

All use `DEMO_PASSWORD` (default `WeConnect2026!`).

| Role | Email |
| --- | --- |
| Company owner (main demo) | `sarah@techflow.example.com` |
| TechFlow Admin | `leila.admin@techflow.example.com` |
| Developer | `ahmad.ali@example.com` |
| Admin | `admin@weconnect.io` |

See console output after seed for the full list.

## Notes

- Pending developers (`nadia`, `youssef`, `karim`) populate admin verification queues; they are **not** match-eligible until verified.
- B6 synthetic personas (`@synthetic.b6.invalid`) live only in automated tests — they are **not** part of this seed.
- Matching uses the same pipeline as `POST /api/company/projects/:id/match` (no Groq required for the default algorithm path).
- To reset completely, drop and recreate the local database, migrate, then seed again.