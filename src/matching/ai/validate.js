import { aiRankingResponseSchema } from './schema.js';
import { preprocessAiRankingResponse } from './preprocess.js';
import { allowedEvidenceKeys, MAX_AI_DIMENSION_DELTA, RUBRIC_DIMENSIONS, weightedRubricTotal } from '../rubric.js';

function filterKeys(keys, allowed) {
  return [...new Set((keys || []).filter(key => allowed.has(key)))];
}

function clampAiDimensions(rubricDimensions, aiDimensions = {}) {
  const merged = { ...rubricDimensions };
  for (const key of RUBRIC_DIMENSIONS) {
    const base = rubricDimensions[key];
    const proposed = aiDimensions[key];
    if (base == null) {
      merged[key] = null;
      continue;
    }
    if (proposed == null || !Number.isFinite(Number(proposed))) continue;
    const delta = Number(proposed) - base;
    const clamped = base + Math.max(-MAX_AI_DIMENSION_DELTA, Math.min(MAX_AI_DIMENSION_DELTA, delta));
    merged[key] = Math.round(Math.min(100, Math.max(0, clamped)));
  }
  return merged;
}

function sanitizeBullets(items, allowed) {
  const out = [];
  for (const item of items || []) {
    const evidenceKeys = filterKeys(item.evidenceKeys, allowed);
    if (!evidenceKeys.length) continue;
    out.push({ text: String(item.text).trim(), evidenceKeys });
  }
  return out;
}

function sanitizeGaps(items, allowed) {
  const out = [];
  for (const item of items || []) {
    const evidenceKeys = filterKeys(item.evidenceKeys, allowed);
    if (!evidenceKeys.length) continue;
    const onlyUnknown = evidenceKeys.every(key => key.startsWith('unknown:'));
    out.push({
      text: String(item.text).trim(),
      evidenceKeys,
      unknown: Boolean(item.unknown || onlyUnknown),
    });
  }
  return out;
}

/**
 * Parse model JSON, clamp scores to rubric, and drop any claim without dossier evidence keys.
 */
export function validateAiRanking(raw, dossiersById, rubricById) {
  const allowedDeveloperIds = [...dossiersById.keys()];
  const prepared = preprocessAiRankingResponse(raw, { allowedDeveloperIds });
  const parsed = aiRankingResponseSchema.parse(prepared);
  const validated = [];
  const seen = new Set();

  for (const row of parsed.candidates) {
    const packet = dossiersById.get(row.developerId)?.packet;
    const rubric = rubricById.get(row.developerId);
    if (!rubric) continue;
    if (!packet || seen.has(row.developerId)) continue;
    seen.add(row.developerId);

    const allowed = allowedEvidenceKeys(packet);
    const dimensions = clampAiDimensions(rubric.dimensions, row.dimensions);
    validated.push({
      developerId: row.developerId,
      dimensions,
      totalScore: weightedRubricTotal(dimensions),
      strengths: sanitizeBullets(row.strengths, allowed),
      gaps: sanitizeGaps(row.gaps, allowed),
      risks: sanitizeBullets(row.risks, allowed),
      explanations: sanitizeBullets(row.explanations, allowed),
      rubricDimensions: rubric.dimensions,
      unknowns: rubric.unknowns,
    });
  }

  return validated;
}
