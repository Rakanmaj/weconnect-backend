function normalizeBullets(list) {
  if (!Array.isArray(list)) return [];
  return list.map(item => {
    if (!item || typeof item !== 'object') return null;
    const keys = item.evidenceKeys || item.evidence_keys || item.keys || [];
    return {
      text: String(item.text || item.summary || item.message || '').trim(),
      evidenceKeys: Array.isArray(keys) ? keys.map(key => String(key).trim()).filter(Boolean) : [],
      unknown: item.unknown === true,
    };
  }).filter(item => item && item.text && item.evidenceKeys.some(Boolean));
}

function coerceDeveloperId(value, allowedIds) {
  const id = String(value || '').trim().toLowerCase();
  if (!id) return null;
  for (const allowed of allowedIds || []) {
    if (String(allowed).toLowerCase() === id) return allowed;
  }
  return value;
}

/**
 * Tolerate common provider JSON variants before strict Zod validation.
 * Does not fabricate evidence keys or scores.
 */
export function preprocessAiRankingResponse(raw, { allowedDeveloperIds } = {}) {
  const container = raw && typeof raw === 'object' ? raw : {};
  const rows = container.candidates || container.results || container.rankings || [];
  const candidates = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const developerId = coerceDeveloperId(row.developerId || row.developer_id || row.id, allowedDeveloperIds);
    if (!developerId) continue;
    const dimensions = row.dimensions || row.scores || row.dimensionScores;
    candidates.push({
      developerId,
      dimensions: dimensions && typeof dimensions === 'object' ? dimensions : undefined,
      strengths: normalizeBullets(row.strengths),
      gaps: normalizeBullets(row.gaps),
      risks: normalizeBullets(row.risks),
      explanations: normalizeBullets(row.explanations || row.summaryPoints),
    });
  }
  return { candidates };
}
