import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeRubric } from '../src/matching/rubric.js';
import { shortlistCandidates } from '../src/matching/shortlist.js';
import { rerankShortlist } from '../src/matching/ai/rerank.js';
import { mockMatchingProvider } from '../src/matching/ai/providers/mock.js';

const brief = { career_path: 'Frontend Developer', skills: ['React', 'CSS', 'TypeScript'] };

function profile(number, {
  skills = brief.skills, verifiedSkills = skills, path = brief.career_path,
  assessment = 82, completions = 4, recent = 0,
} = {}) {
  const id = number.toString().padStart(8, '0') + '-0000-4000-8000-000000000000';
  return {
    row: { id, skills, career_path: path, weekly_hours: 25, completions,
      placement_score: assessment, recent_recommendation_count: recent },
    packet: {
      identity: { careerPath: path },
      claimed: { skills },
      demonstrated: {
        skills: verifiedSkills,
        completionCount: completions,
        activities: [],
        assessments: assessment == null ? [] : [{ id: 'growth.assessment:0', bestScore: assessment, careerPaths: [path] }],
        companyProjects: [],
      },
    },
  };
}

async function match(project, profiles, strategy = 'algorithm', provider = mockMatchingProvider, limit = 20) {
  const dossiersById = new Map(profiles.map(({ row, packet }) => [row.id, { packet }]));
  const rows = profiles.map(({ row }) => row);
  const broadPool = shortlistCandidates(project, rows, dossiersById, 50).candidates;
  const shortlist = shortlistCandidates(project, broadPool.map(entry => entry.row), dossiersById, limit);
  return rerankShortlist({ brief: project, shortlistEntries: shortlist.candidates, dossiersById, strategy, provider });
}

test('verified evidence counts once per requested skill', () => {
  const candidate = profile(1, { skills: ['React'], verifiedSkills: ['React', 'React'] });
  assert.equal(computeRubric({ ...brief, skills: ['React', 'CSS'] }, candidate.packet).dimensions.technical, 50);
});

test('project changes return appropriate specialists while keeping evidence-based ranks', async () => {
  const projects = [
    brief,
    { career_path: 'Backend Developer', skills: ['Node.js', 'PostgreSQL', 'REST'] },
    { career_path: 'Backend Developer', skills: ['Python', 'FastAPI', 'Docker'] },
    { career_path: 'Full-Stack Developer', skills: ['Svelte', 'Go', 'Redis'] },
  ];
  const specialists = projects.map((project, index) =>
    Array.from({ length: 6 }, (_, offset) =>
      profile(index * 10 + offset + 11, { skills: project.skills, path: project.career_path })));
  const generalists = Array.from({ length: 4 }, (_, i) => profile(i + 1, {
    skills: projects.flatMap(project => project.skills), verifiedSkills: ['Git'], assessment: 98, completions: 8,
  }));
  const profiles = [...generalists, ...specialists.flat()];
  const shown = new Set();
  for (const strategy of ['algorithm', 'hybrid']) {
    for (const [index, project] of projects.entries()) {
      const expected = new Set(specialists[index].map(({ row }) => row.id));
      const { matches } = await match(project, profiles, strategy);
      assert.equal(matches.length, 4);
      assert.ok(matches.filter(row => expected.has(row.developerId)).length >= 3,
        strategy + ' should prioritize the specialist cohort for ' + project.skills.join(', '));
      assert.ok(matches.every(row => row.totalScore >= 0 && row.totalScore <= 100));
      matches.forEach(row => shown.add(row.developerId));
    }
  }
  assert.ok(shown.size >= 12);
});

test('similar projects expose equally qualified developers beyond the first 50 candidates', async (t) => {
  const cohort = Array.from({ length: 64 }, (_, i) => profile(i + 1));
  const seen = new Set();
  for (let project = 0; project < 16; project++) {
    const { matches } = await match(brief, cohort, 'hybrid');
    assert.equal(new Set(matches.map(row => row.developerId)).size, 4);
    for (const result of matches) {
      seen.add(result.developerId);
      cohort.find(candidate => candidate.row.id === result.developerId).row.recent_recommendation_count++;
    }
  }
  t.diagnostic(seen.size + ' distinct strong developers shown across 64 recommendation slots');
  assert.equal(seen.size, 64);
});

test('the last slot can surface a comparable developer without displacing clearly stronger candidates', async () => {
  const leaders = [1, 2, 3].map(i => profile(i, { assessment: 98, completions: 8, recent: 15 }));
  const incumbent = profile(4, { assessment: 89, recent: 8 });
  const comparable = profile(5, { assessment: 84, recent: 0 });
  const weak = profile(6, { skills: ['React'], verifiedSkills: [], recent: 0 });
  const { matches } = await match(brief, [...leaders, incumbent, comparable, weak]);
  assert.deepEqual(matches.slice(0, 3).map(row => row.developerId), leaders.map(({ row }) => row.id));
  assert.equal(matches[3].developerId, comparable.row.id);
  assert.match(matches[3].reasons.join(' '), /fewer recent recommendations/i);
  assert.equal(matches[3].totalScore, computeRubric(brief, comparable.packet).totalScore);
  const clearlyWeaker = profile(7, { assessment: 60, completions: 1 });
  const { matches: strict } = await match(brief, [...leaders, incumbent, clearlyWeaker]);
  assert.equal(strict[3].developerId, incumbent.row.id);
});

test('a model that returns four names cannot hide an omitted stronger candidate', async () => {
  const strongest = profile(11, { assessment: 98, completions: 8 });
  const remaining = [21, 22, 23, 24, 25].map(i => profile(i, { completions: 2 }));
  const selective = {
    name: 'groq',
    async rank() {
      return { candidates: remaining.slice(0, 4).map(({ row }) => ({ developerId: row.id })) };
    },
  };
  const { matches } = await match(brief, [...remaining, strongest], 'hybrid', selective);
  assert.equal(matches[0].developerId, strongest.row.id);
});

test('an unrelated placement score does not replace evidence for the requested role', () => {
  const candidate = profile(1);
  candidate.packet.demonstrated.assessments.push({
    id: 'growth.assessment:1', bestScore: 99, careerPaths: ['Backend Developer'],
  });
  assert.equal(computeRubric(brief, candidate.packet).dimensions.assessments, 82);
});

test('past delivery quality, timeliness and requirements accuracy affect the fit score', () => {
  const onTime = profile(1);
  const late = profile(2);
  onTime.packet.demonstrated.companyProjects = [
    { id: 'delivery.evaluation:0', outcome: 'completed', score: 85, onTime: true, requirementsAccuracy: 95 },
  ];
  late.packet.demonstrated.companyProjects = [
    { id: 'delivery.evaluation:0', outcome: 'completed', score: 85, onTime: false, requirementsAccuracy: 60 },
  ];
  assert.ok(computeRubric(brief, onTime.packet).dimensions.deliveryHistory >
    computeRubric(brief, late.packet).dimensions.deliveryHistory);
  assert.equal(computeRubric(brief, profile(3).packet).dimensions.deliveryHistory, null);
});
