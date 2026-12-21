import { rankDevelopers } from '../marketplace.js';
import { expandSkillTerms } from './embeddings/skill-catalog.js';
import { embeddingSimilarityForMatch, embeddingStatus } from './embeddings/store.js';
import { relevantAssessments } from './rubric.js';

const RELATED_PATHS = {
  'Full-Stack Developer': new Set(['Frontend Developer', 'Backend Developer', 'Full-Stack Developer']),
  'Frontend Developer': new Set(['Frontend Developer', 'Full-Stack Developer']),
  'Backend Developer': new Set(['Backend Developer', 'Full-Stack Developer']),
};

function normalizeSkill(value) {
  return String(value || '').trim().toLowerCase();
}

function skillOverlapScore(wantedSkills, claimedSkills, demonstratedSkills) {
  const wanted = expandSkillTerms(wantedSkills);
  if (!wanted.size) return { score: 0, demonstratedHits: 0, claimedHits: 0 };
  const claimed = expandSkillTerms(claimedSkills);
  const demonstrated = expandSkillTerms(demonstratedSkills);
  let demonstratedHits = 0;
  let claimedHits = 0;
  for (const skill of wanted) {
    if (demonstrated.has(skill)) demonstratedHits += 1;
    else if (claimed.has(skill)) claimedHits += 1;
  }
  const denom = Math.max(1, wanted.size * 2);
  const score = (demonstratedHits * 2 + claimedHits) / denom;
  return { score, demonstratedHits, claimedHits };
}

function pathAffinity(briefPath, developerPath) {
  if (!briefPath || !developerPath) return 0.35;
  if (briefPath === developerPath) return 1;
  const related = RELATED_PATHS[briefPath];
  if (related?.has(developerPath)) return 0.75;
  return 0.4;
}

function deliveryScore(packet) {
  const evals = packet?.demonstrated?.companyProjects || [];
  if (!evals.length) return 0;
  const completed = evals.filter(row => row.outcome === 'completed');
  const avg = completed.length
    ? completed.reduce((sum, row) => sum + Number(row.score || 0), 0) / completed.length
    : 0;
  return Math.min(1, (completed.length * 0.15) + (avg / 100) * 0.5);
}

function assessmentScore(packet, careerPath) {
  const rows = relevantAssessments(packet, careerPath);
  if (!rows.length) return null;
  const best = Math.max(...rows.map(row => Number(row.bestScore || 0)));
  return Math.min(1, best / 100);
}

/** Multi-signal shortlist; does not hard-exclude on career path or missing skill tags. */
export function scoreForShortlist(brief, row, packet, semanticScore) {
  const wantedList = (brief.skills || []).map(normalizeSkill);
  const claimedList = (packet?.claimed?.skills || row.skills || []).map(normalizeSkill);
  const demonstratedList = (packet?.demonstrated?.skills || row.practice_skills || []).map(normalizeSkill);
  const skills = skillOverlapScore(wantedList, claimedList, demonstratedList);
  const path = pathAffinity(brief.career_path, row.career_path || packet?.identity?.careerPath);
  const practice = Math.min(1, Number(packet?.demonstrated?.completionCount ?? row.completions ?? 0) / 8);
  const placement = row.placement_score == null ? null : Math.min(1, Number(row.placement_score) / 100);
  const assessment = assessmentScore(packet, brief.career_path);
  const delivery = deliveryScore(packet);
  const milestones = Math.min(1, Number(packet?.demonstrated?.milestonesAccepted ?? 0) / 5);

  const placementComponent = assessment ?? (packet ? null : placement) ?? 0.25;
  const embeddingSim = semanticScore ?? (packet ? embeddingSimilarityForMatch(brief, packet) : 0);
  const total = (
    skills.score * 0.28 +
    path * 0.12 +
    practice * 0.18 +
    placementComponent * 0.2 +
    delivery * 0.12 +
    milestones * 0.06 +
    embeddingSim * 0.04
  );

  return {
    developerId: row.id,
    total: Math.round(total * 10000) / 100,
    breakdown: {
      skillsDemonstrated: Math.round(skills.demonstratedHits),
      skillsClaimedOnly: Math.round(skills.claimedHits),
      pathFit: Math.round(path * 100),
      labPractice: Math.round(practice * 100),
      assessments: assessment == null ? null : Math.round(assessment * 100),
      deliveryHistory: Math.round(delivery * 100),
      milestones: Math.round(milestones * 100),
      embeddingFit: Math.round(embeddingSim * 100),
      embeddingMethod: semanticScore == null ? 'skill aliases' : 'MiniLM',
    },
  };
}

export function shortlistCandidates(brief, rows, dossiersById, limit = 20, semanticScores = new Map()) {
  const scored = rows.map(row => {
    const packet = dossiersById.get(row.id)?.packet;
    return { row, shortlist: scoreForShortlist(brief, row, packet, semanticScores.get(row.id)) };
  });
  scored.sort((a, b) => b.shortlist.total - a.shortlist.total ||
    recentRecommendations(a.row) - recentRecommendations(b.row) || String(a.row.id).localeCompare(String(b.row.id)));
  const top = scored.slice(0, limit);
  const legacy = rankDevelopers(brief, rows);
  const legacyTopId = legacy[0]?.id;
  const inShortlist = top.some(entry => entry.row.id === legacyTopId);
  return { candidates: top, legacyAlgorithmTopIncluded: inShortlist, poolSize: rows.length };
}

export function recentRecommendations(row) {
  return Number(row.recent_recommendation_count || 0);
}

export function embeddingShortlistPlaceholder() {
  return embeddingStatus();
}
