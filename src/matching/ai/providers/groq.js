import { groqJson } from '../../../ai/groq.js';

const SYSTEM = `You are the WeConnect project matching assistant. Output JSON only.

Return exactly: { "candidates": [ { "developerId", "dimensions", "strengths", "gaps", "risks", "explanations" } ] }

Rules:
- Copy each developerId UUID exactly from the input (same string).
- evidenceKeys must be chosen ONLY from that developer's allowedEvidenceKeys array (exact strings).
- For missing dossier data, use unknown:* keys and set gap.unknown=true. Never score unknowns as zero competence.
- dimensions: optional numeric 0-100 per key (technical, practicalExperience, assessments, deliveryHistory, requirementsFit).
  When rubric.dimensions provides a number, stay within ±8. When rubric shows null, omit that dimension key.
- Each strengths/gaps/risks/explanations item: { "text": string, "evidenceKeys": string[], "unknown"?: boolean for gaps }.
- Do not invent skills, projects, or assessment results not supported by allowedEvidenceKeys.
- Prefer fewer grounded bullets over speculative claims.

Example gap: { "text": "No company delivery evaluations on record yet.", "evidenceKeys": ["unknown:assessments"], "unknown": true }`;

export function createGroqMatchingProvider({ fetchImpl, model, timeoutMs } = {}) {
  return {
    name: 'groq',
    async rank({ brief, items }) {
      const payload = {
        project: {
          careerPath: brief.career_path,
          skills: brief.skills || [],
          summary: brief.summary || '',
        },
        candidates: items.map(item => ({
          developerId: item.developerId,
          allowedEvidenceKeys: [...item.allowedEvidenceKeys],
          rubric: {
            dimensions: item.rubric?.dimensions,
            evidenceByDimension: item.rubric?.evidenceByDimension,
            unknowns: item.rubric?.unknowns,
            totalScore: item.rubric?.totalScore,
          },
          dossierExcerpt: item.packetText.slice(0, 6000),
        })),
      };
      const messages = [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: JSON.stringify(payload) },
      ];
      return groqJson({
        messages,
        model,
        temperature: 0,
        fetchImpl: fetchImpl
          ? async (url, options) => fetchImpl(url, { ...options, signal: AbortSignal.timeout(timeoutMs || 25000) })
          : fetch,
      });
    },
  };
}