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

export function relevantAssessments(packet, careerPath) {
  return (packet?.demonstrated?.assessments || []).filter(assessment =>
    assessment.bestScore != null && (!careerPath || !assessment.careerPaths?.length || assessment.careerPaths.includes(careerPath)));
}

function skillEvidence(packet, briefSkills) {
  const wanted = new Set((briefSkills || []).map(normalizeSkill));
  const demonstrated = new Set((packet?.demonstrated?.skills || []).map(normalizeSkill));
  const claimed = new Set((packet?.claimed?.skills || []).map(normalizeSkill));
  if (!wanted.size) return { score: 50, keys: [], demonstratedHits: 0, claimedHits: 0 };
  let demonstratedHits = 0;
  let claimedHits = 0;
  const keys = [];
  for (const [index, skill] of (packet?.claimed?.skills || []).entries()) {
    if (wanted.has(normalizeSkill(skill))) keys.push(`claimed.skill:${index}`);
  }
  for (const [index, skill] of (packet?.demonstrated?.skills || []).entries()) {
    if (wanted.has(normalizeSkill(skill))) {
      keys.push(`demonstrated.skill:${index}`);
    }
  }
  for (const skill of wanted) {
    if (demonstrated.has(skill)) demonstratedHits += 1;
    else if (claimed.has(skill)) claimedHits += 1;
  }
  const score = Math.round(((demonstratedHits * 2 + claimedHits) / (wanted.size * 2)) * 100);
  return { score: Math.min(100, Math.max(0, score)), keys: [...new Set(keys)], demonstratedHits, claimedHits };
}

export function computeRubric(brief, packet) {
  const pathMatch = packet?.identity?.careerPath && brief?.career_path
    ? packet.identity.careerPath === brief.career_path ? 100 : 55
    : null;
  const completions = Number(packet?.demonstrated?.completionCount || 0);
  const practiceScore = Math.min(100, Math.round((completions / 8) * 100));
  const activityKeys = (packet?.demonstrated?.activities || []).slice(0, 5).map(row => row.id);

  const assessments = relevantAssessments(packet, brief?.career_path);
  const assessmentKeys = assessments.map(row => row.id);
  const bestAssessment = assessments.length
    ? Math.max(...assessments.map(row => Number(row.bestScore || 0)))
    : null;

  const projects = packet?.demonstrated?.companyProjects || [];
  const deliveryKeys = projects.map(row => row.id);
  const completed = projects.filter(row => row.outcome === 'completed');
  const deliveryScore = scoreDelivery(projects, completed);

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
    skillCoverage: { demonstrated: skills.demonstratedHits, claimed: skills.claimedHits },
    totalScore: weightedRubricTotal(dimensions),
  };
}

function scoreDelivery(projects, completed) {
  if (!projects.length) return null;
  if (!completed.length) return 0;
  const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const quality = completed
    .filter(project => project.score != null)
    .map(project => Number(project.score));
  const onTime = completed
    .filter(project => typeof project.onTime === 'boolean')
    .map(project => project.onTime ? 100 : 0);
  const accuracy = completed
    .filter(project => project.requirementsAccuracy != null)
    .map(project => Number(project.requirementsAccuracy));
  const evidence = [[quality, 0.6], [onTime, 0.2], [accuracy, 0.2]];
  let total = 0;
  let weight = 0;
  for (const [values, contribution] of evidence) {
    if (!values.length) continue;
    total += average(values) * contribution;
    weight += contribution;
  }
  const completionRate = completed.length / projects.length;
  return Math.min(100, Math.round(weight ? completionRate * 60 + (total / weight) * 0.4 : completionRate * 100));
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
