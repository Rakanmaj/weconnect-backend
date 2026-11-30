import { matchingConfig } from './config.js';

export const RUBRIC_DIMENSIONS = [
  'technical',
  'practicalExperience',
  'assessments',
  'deliveryHistory',
  'requirementsFit',
];

export const RUBRIC_WEIGHTS = {
  technical: 0.22,
  practicalExperience: 0.22,
  assessments: 0.18,
  deliveryHistory: 0.18,
  requirementsFit: 0.2,
};

function normalizeSkill(value) {
  return String(value || '').trim().toLowerCase();
}

function skillEvidence(packet, briefSkills) {
  const wanted = new Set((briefSkills || []).map(normalizeSkill));
  const demonstrated = new Set((packet?.demonstrated?.skills || []).map(normalizeSkill));
  const claimed = new Set((packet?.claimed?.skills || []).map(normalizeSkill));
  if (!wanted.size) return { score: 50, keys: [] };
  let demonstratedHits = 0;
  let claimedHits = 0;
  const keys = [];
  for (const [index, skill] of (packet?.claimed?.skills || []).entries()) {
    if (wanted.has(normalizeSkill(skill))) keys.push(`claimed.skill:${index}`);
  }
  for (const [index, skill] of (packet?.demonstrated?.skills || []).entries()) {
    if (wanted.has(normalizeSkill(skill))) {
      demonstratedHits += 1;
      keys.push(`demonstrated.skill:${index}`);
    }
  }
  for (const skill of wanted) {
    if (demonstrated.has(skill)) demonstratedHits += 1;
    else if (claimed.has(skill)) claimedHits += 1;
  }
  const score = Math.round(((demonstratedHits * 2 + claimedHits) / (wanted.size * 2)) * 100);
  return { score: Math.min(100, Math.max(0, score)), keys: [...new Set(keys)] };
}

export function computeRubric(brief, packet) {
  const pathMatch = packet?.identity?.careerPath && brief?.career_path
    ? packet.identity.careerPath === brief.career_path ? 100 : 55
    : null;
  const completions = Number(packet?.demonstrated?.completionCount || 0);
  const practiceScore = Math.min(100, Math.round((completions / 8) * 100));
  const activityKeys = (packet?.demonstrated?.activities || []).slice(0, 5).map(row => row.id);

  const assessments = packet?.demonstrated?.assessments || [];
  const assessmentKeys = assessments.map(row => row.id);
  const bestAssessment = assessments.length
    ? Math.max(...assessments.map(row => Number(row.bestScore || 0)))
    : null;

  const projects = packet?.demonstrated?.companyProjects || [];
  const deliveryKeys = projects.map(row => row.id);
  const completed = projects.filter(row => row.outcome === 'completed');
  const deliveryScore = projects.length
    ? Math.min(100, Math.round((completed.length / Math.max(projects.length, 1)) * 60
      + (completed.reduce((sum, row) => sum + Number(row.score || 0), 0) / Math.max(completed.length, 1)) * 0.4))
    : null;

  const skills = skillEvidence(packet, brief?.skills || []);
  const requirementsFit = pathMatch == null
    ? skills.score
    : Math.round(skills.score * 0.65 + pathMatch * 0.35);

  const dimensions = {
    technical: skills.score,
    practicalExperience: practiceScore,
    assessments: bestAssessment == null ? null : Math.min(100, Math.round(bestAssessment)),
    deliveryHistory: deliveryScore,
    requirementsFit,
  };

  const evidenceByDimension = {
    technical: skills.keys,
    practicalExperience: activityKeys,
    assessments: assessmentKeys,
    deliveryHistory: deliveryKeys,
    requirementsFit: [...skills.keys, ...(pathMatch != null ? ['identity:careerPath'] : [])],
  };

  const unknowns = (packet?.unknown || []).map(row => ({
    field: row.field,
    reason: row.reason,
    key: `unknown:${row.field}`,
  }));

  return {
    rubricVersion: matchingConfig().rubricVersion,
    dimensions,
    evidenceByDimension,
    unknowns,
    totalScore: weightedRubricTotal(dimensions),
  };
}

export function weightedRubricTotal(dimensions) {
  let weightSum = 0;
  let acc = 0;
  for (const [key, weight] of Object.entries(RUBRIC_WEIGHTS)) {
    const value = dimensions[key];
    if (value == null) continue;
    weightSum += weight;
    acc += value * weight;
  }
  if (!weightSum) return 0;
  return Math.round((acc / weightSum) * 100) / 100;
}

export function allowedEvidenceKeys(packet) {
  const fromSources = (packet?.sources || []).map(row => row.key);
  const unknownKeys = (packet?.unknown || []).map(row => `unknown:${row.field}`);
  return new Set([...fromSources, ...unknownKeys, 'identity:careerPath']);
}

export const MAX_AI_DIMENSION_DELTA = 8;