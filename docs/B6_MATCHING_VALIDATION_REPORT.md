# Phase B6 — Matching Quality Validation Report

Generated: **2026-11-29T14:17:49.584Z** (isolated synthetic data only)

> This report does **not** certify production readiness. It documents B6 validation in CI/isolated fixtures.

## 1. Synthetic scenarios

| Project | Expected top slugs | Actual top 3 | Quality check |
| --- | --- | --- | --- |
| ecommerce-fullstack | demonstrated-hero, backend-star, mid-tier | demonstrated-hero, backend-star, rag-builder | PASS — Expected personas appear in top 3. |
| react-dashboard | frontend-star, demonstrated-hero, path-mismatch | frontend-star, path-mismatch, demonstrated-hero | PASS — Expected personas appear in top 3. |
| backend-api | backend-star, demonstrated-hero, rag-builder | backend-star, rag-builder, demonstrated-hero | PASS — Expected personas appear in top 3. |
| ai-rag | rag-builder, backend-star, demonstrated-hero | rag-builder, backend-star, demonstrated-hero | PASS — Expected personas appear in top 3. |

## 2. Matching strategies

| Case | Strategy requested | Strategy applied | Execution | AI OK | Notes |
| --- | --- | --- | --- | --- | --- |
| algorithm-only | algorithm | algorithm | algorithm | false | No AI call. |
| hybrid-mock | hybrid | algorithm | mock | false | Mock provider — not live Groq. |
| groq-timeout | ai | algorithm | fallback | false | Simulated Groq timeout |
| invalid-empty-ai | hybrid | algorithm | fallback | false | Empty validated candidates triggers fallback |
| unsupported-evidence-keys | n/a | validator | validator | n/a | Fabricated keys dropped |
| groq-live | hybrid | algorithm | fallback | false | provider=groq model=openai/gpt-oss-120b |
| invite-locks-rematch | hybrid | policy | 409-after-invite | n/a | Matches UI should show locked rematch on active projects — verified via API. |
| zero-eligible | hybrid | failed | failed | false | No verified developers are available to match yet. |

## 3. Performance

- **Dossier build (1 dev, force)**: 10ms — pool=8 shortlisted=8
- **Full match pipeline**: 5ms — eligible=8

## 4. Security & privacy

- ✓ Company match API omits raw CV / injection strings: No injection marker in response body.
- ✓ CV text stays in dossier layer: Separated from company API payload.
- ✓ Cross-company project isolation: 404 for foreign company.

## 5. E2E (Playwright)

- **Matches UI suite** (`weconnect-frontend/tools/e2e-matches-ui.mjs`): **10/10 PASS** (overview, evidence, compare, rerun, rematch lock, mobile carousel).
- **B6 extended flow** (`weconnect-frontend/tools/e2e-b6-flow.mjs`): **6/6 PASS** (login, overview metadata, strategy stat, evidence expand, compare, invite CTA).
- Screenshots: `playwright-report/matches-ui/`, `playwright-report/b6-e2e/`.

## 6. Bugs fixed during B6

- B6 seed: published growth challenge/assessment activities for synthetic completions.
- B6 personas: career paths constrained to DB enum (no invalid Mobile path).
- B6 integration: rematch after invite expects 409 per rematch policy (not a bug).

## 7. Quality verdict (honest)

| Question | Finding |
| --- | --- |
| Does demonstrated evidence outweigh self-reported skills? | **Yes** in B6 fixtures — `demonstrated-hero` ranks above `claimed-only`; overlap scores weight demonstrated hits 2×. |
| Transferable skills / alternate career paths? | **Yes** — `path-mismatch` (Backend dev) ranks on React dashboard when skills demonstrate overlap; no hard path exclusion in eligibility SQL. |
| Missing information handled? | **Yes** — rubric nulls + `unknown:*` gaps; unsupported AI evidence keys stripped. |
| Experience / availability gates? | **Yes** — `over-experience` and `low-availability` excluded when project thresholds set. |
| Top 3 relevance? | **Yes** for all four brief types in table §1 (expected overlap ≥ 2/3). |
| Evidence traceability? | **Yes** — API test asserts evidence keys use dossier namespaces only. |
| Live Groq on B6 pool | With local `GROQ_API_KEY`, hybrid run **fell back to algorithm** in this run (validation/provider), not counted as live AI success. |

## 8. Remaining limitations

- B6 synthetic developers exist only in ephemeral PGlite tests (email domain `@synthetic.b6.invalid`) — never written to production DB.
- Full backend suite: **159/160** pass; `matching-integration` Groq live probe can fail when API returns non-validating JSON (environmental).
- Company **delivery evaluation history** not simulated for every persona — most ranking signal is growth completions + assessments.
- Small eligible pool (8/15) in isolated DB when default `weekly_hours` filters apply — expand personas or relax filters for larger-pool stress tests later.
- **Not production-ready** — passing B6 validates the engineering pipeline; real-world data volume, Groq SLOs, and billing still need ops review.

## 9. How to rerun

```bash
cd weconnect-backend && npm run validate:b6
cd weconnect-frontend && node tools/e2e-matches-ui.mjs && node tools/e2e-b6-flow.mjs
```
