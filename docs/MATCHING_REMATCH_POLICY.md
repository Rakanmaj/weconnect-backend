# Project rematch policy (current behavior)

## When matching is allowed

`POST /api/company/projects/:id/match` accepts projects in status **`ready`** or **`matched`** only.

## When matching is blocked

Once invitations move the project to **`active`** (via `POST …/invites`), rematch returns **409** with *"Matching requires a published project with no invitations sent."*

The same 409 applies to **`closed`** and **`draft`** projects.

## What rematch changes

On an allowed rematch:

- Rows with status **`proposed`** are **deleted** and replaced with a new top-3 shortlist.
- Matches in **`invited`**, **`accepted`**, **`selected`**, **`hired`**, **`declined`**, **`eliminated`**, or **`expired`** are **never deleted or re-ranked**.
- Developers tied to a non-proposed match on that project are **excluded** from the eligible pool (they will not receive a duplicate proposed row).

## Rationale

- **Invitation is a commitment signal** — developers may already be reviewing the brief; reranking while invitations are live would confuse accountability and audit trails.
- **Delivery state** — `active` projects may have phase submissions; rematch could desync company UI from engagement records.
- **Proposed refresh** — Companies can still **refresh proposed** candidates on **`matched`** projects *before* sending invitations (e.g. after profile updates or brief edits).

## Recommendation (no change in B5)

| Option | Pros | Cons |
|--------|------|------|
| **Keep block on `active` (current)** | Clear lifecycle; safe for engagements | Cannot refresh proposals after partial invites without workflow changes |
| **Allow rematch on `active` with proposed-only refresh** | More flexibility for companies | Risk of overlapping invites; needs UX for “stale” proposed vs live invitations |
| **Allow rematch only if zero invites sent** | Simpler rule | Stricter than today (`matched` + some manual states) |

**Recommendation:** Keep the current rule through the Matches UI launch. If product later needs “refresh proposals while interviews run”, add an explicit **`POST …/match?scope=proposed`** behind a feature flag, with UI warnings and audit logging — do not silently rematch on `active` without that design.

## Related API fields

- `GET /api/company/projects/:id` → **`lastMatchRun`** describes the latest pipeline execution (including failed attempts).
- `candidate_evidence.matching.executionStatus` distinguishes **`live_ai`**, **`mock`**, **`algorithm`**, **`fallback`**, and legacy rows (**`legacy`**).