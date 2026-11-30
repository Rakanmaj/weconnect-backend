# Phase B6 — Matching Quality Validation Report

Generated: **2026-11-30T11:21:12.932Z** (isolated synthetic data only)

> This report does **not** certify production readiness. It documents B6 validation in CI/isolated fixtures.

## 1. Synthetic scenarios

| Project | Expected top slugs | Actual top 3 | Quality check |
| --- | --- | --- | --- |
| ecommerce-fullstack | demonstrated-hero, backend-star, mid-tier | demonstrated-hero, backend-star, rag-builder, frontend-star | PASS — Expected personas appear in top 3. |
| react-dashboard | frontend-star, demonstrated-hero, path-mismatch | frontend-star, path-mismatch, demonstrated-hero, backend-star | PASS — Expected personas appear in top 3. |
| backend-api | backend-star, demonstrated-hero, rag-builder | backend-star, rag-builder, demonstrated-hero, frontend-star | PASS — Expected personas appear in top 3. |
| ai-rag | rag-builder, backend-star, demonstrated-hero | rag-builder, backend-star, demonstrated-hero, frontend-star | PASS — Expected personas appear in top 3. |

## 2. Matching strategies

| Case | Strategy requested | Strategy applied | Execution | AI OK | Notes |
| --- | --- | --- | --- | --- | --- |
| algorithm-only | algorithm | algorithm | algorithm | false | No AI call. |
| hybrid-mock | hybrid | algorithm | mock | false | Mock provider — not live Groq. |
| groq-timeout | ai | algorithm | fallback | false | Simulated Groq timeout |
| invalid-empty-ai | hybrid | algorithm | fallback | false | Empty validated candidates triggers fallback |
| unsupported-evidence-keys | n/a | validator | validator | n/a | Fabricated keys dropped |
| groq-live | hybrid | hybrid | live_ai | true | provider=groq model=openai/gpt-oss-120b |
| invite-locks-rematch | hybrid | policy | 409-after-invite | n/a | Matches UI should show locked rematch on active projects — verified via API. |
| zero-eligible | hybrid | failed | failed | false | No verified developers are available to match yet. |

## 3. Performance

- **Dossier build (1 dev, force)**: 19ms — pool=8 shortlisted=8
- **Full match pipeline**: 11ms — eligible=8

## 4. Security & privacy

- ✓ Company match API omits raw CV / injection strings: No injection marker in response body.
- ✓ CV text stays in dossier layer: Separated from company API payload.
- ✓ Cross-company project isolation: 404 for foreign company.

## 5. E2E (Playwright)

- Not run in this CI pass (see `tools/b6-validate.mjs` with live servers).

## 6. Bugs fixed during B6

- B6 seed: published growth challenge/assessment activities for synthetic completions.
- B6 personas: career paths constrained to DB enum (no invalid Mobile path).
- B6 integration: rematch after invite expects 409 per rematch policy (not a bug).

## 7. Remaining limitations

- B6 synthetic developers exist only in ephemeral PGlite tests (email domain @synthetic.b6.invalid).
- Live Groq results depend on GROQ_API_KEY; without it, hybrid reports mock/fallback honestly.
- Company delivery evaluations are not fully simulated for every persona — practice/assessment drive most ranking tests.
- Playwright B6 flow requires running frontend + API locally; documented separately when servers are up.
