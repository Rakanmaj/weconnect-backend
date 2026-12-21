import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeRubric, weightedRubricTotal } from '../src/matching/rubric.js';
import { validateAiRanking } from '../src/matching/ai/validate.js';
import { rerankShortlist } from '../src/matching/ai/rerank.js';
import { mockMatchingProvider } from '../src/matching/ai/providers/mock.js';
import { createGroqMatchingProvider } from '../src/matching/ai/providers/groq.js';

const brief = { career_path: 'Frontend Developer', skills: ['React', 'JavaScript'] };

const packetA = {
  identity: { careerPath: 'Frontend Developer', developerId: '00000000-0000-4000-8000-000000000001' },
  claimed: { skills: ['React', 'JavaScript', 'CSS'] },
  demonstrated: { skills: ['React', 'JavaScript'], completionCount: 4, activities: [{ id: 'growth.completion:0', title: 'Lab' }], assessments: [{ id: 'growth.assessment:0', bestScore: 82 }], companyProjects: [] },
  sources: [{ key: 'demonstrated.skill:0', type: 'demonstrated_skill', value: 'React' }],
  unknown: [{ field: 'cv', reason: 'No CV uploaded' }],
};

const packetB = {
  identity: { careerPath: 'Backend Developer' },
  claimed: { skills: ['React', 'Node.js'] },
  demonstrated: { skills: [], completionCount: 0, activities: [], assessments: [], companyProjects: [] },
  sources: [{ key: 'claimed.skill:0', type: 'claimed_skill', value: 'React' }],
  unknown: [{ field: 'assessments', reason: 'No passed placement assessments on record' }],
};

const idA = '00000000-0000-4000-8000-000000000001';
const idB = '00000000-0000-4000-8000-000000000002';

test('rubric marks missing assessments as unknown not zero', () => {
  const rubric = computeRubric(brief, packetB);
  assert.equal(rubric.dimensions.assessments, null);
  assert.ok(rubric.unknowns.some(row => row.field === 'assessments'));
  const total = weightedRubricTotal(rubric.dimensions);
  assert.ok(total > 0);
  assert.ok(total < 100);
});

test('validateAiRanking rejects fabricated evidence keys', () => {
  const dossiers = new Map([[idA, { packet: packetA }]]);
  const rubricById = new Map([[idA, computeRubric(brief, packetA)]]);
  const validated = validateAiRanking({
    candidates: [{
      developerId: idA,
      strengths: [{ text: 'Fake claim', evidenceKeys: ['fabricated:1'] }],
      gaps: [],
      risks: [],
      explanations: [],
    }],
  }, dossiers, rubricById);
  assert.equal(validated[0].strengths.length, 0);
});

test('a model bullet with no evidence does not discard the rest of a valid ranking', () => {
  const dossiers = new Map([[idA, { packet: packetA }]]);
  const rubricById = new Map([[idA, computeRubric(brief, packetA)]]);
  const [validated] = validateAiRanking({
    candidates: [{
      developerId: idA,
      gaps: [{ text: 'Unsupported gap.', evidenceKeys: [] }],
      strengths: [{ text: 'React demonstrated.', evidenceKeys: ['demonstrated.skill:0'] }],
    }],
  }, dossiers, rubricById);
  assert.equal(validated.developerId, idA);
  assert.deepEqual(validated.gaps, []);
  assert.equal(validated.strengths.length, 1);
});

test('validateAiRanking clamps dimension deltas to rubric bounds', () => {
  const dossiers = new Map([[idA, { packet: packetA }]]);
  const rubricById = new Map([[idA, computeRubric(brief, packetA)]]);
  const base = rubricById.get(idA).dimensions.technical;
  const validated = validateAiRanking({
    candidates: [{
      developerId: idA,
      dimensions: { technical: Math.min(100, base + 25) },
      strengths: [{ text: 'Skills on record', evidenceKeys: ['demonstrated.skill:0'] }],
      gaps: [],
      risks: [],
      explanations: [],
    }],
  }, dossiers, rubricById);
  assert.ok(validated[0].dimensions.technical <= base + 8);
});

test('hybrid rerank uses mock provider and returns UI evidence contract', async () => {
  const shortlist = [
    { row: { id: idA, career_path: 'Frontend Developer', skills: packetA.claimed.skills, completions: 4, practice_skills: ['React'], weekly_hours: 25, placement_score: 82 }, shortlist: { breakdown: { labPractice: 50 } } },
    { row: { id: idB, career_path: 'Backend Developer', skills: packetB.claimed.skills, completions: 0, practice_skills: [], weekly_hours: 25, placement_score: null }, shortlist: { breakdown: {} } },
  ];
  const dossiersById = new Map([
    [idA, { packet: packetA, packetText: 'Developer A dossier' }],
    [idB, { packet: packetB, packetText: 'Developer B dossier' }],
  ]);
  const result = await rerankShortlist({
    brief,
    shortlistEntries: shortlist,
    dossiersById,
    strategy: 'hybrid',
    provider: mockMatchingProvider,
  });
  assert.equal(result.run.strategyRequested, 'hybrid');
  assert.equal(result.run.strategyApplied, 'algorithm');
  assert.equal(result.run.executionStatus, 'mock');
  assert.equal(result.run.aiSucceeded, false);
  assert.equal(result.run.provider, 'mock');
  assert.equal(result.matches.length, 2);
  const top = result.matches[0];
  assert.ok(top.candidateEvidence.matching);
  assert.ok(top.candidateEvidence.matching.dimensions);
  assert.ok(Array.isArray(top.candidateEvidence.matching.strengths));
  assert.ok(top.candidateEvidence.matching.gaps.every(gap => gap.unknown === true || gap.evidenceKeys?.length));
  assert.equal(top.candidateEvidence.matching.dimensions.assessments ?? null, result.matches.find(m => m.developerId === idA).candidateEvidence.matching.dimensions.assessments ?? null);
});

test('rerank falls back to algorithm when provider throws', async () => {
  const shortlist = [
    { row: { id: idA, career_path: 'Frontend Developer', skills: ['React'], completions: 2, weekly_hours: 25 }, shortlist: { breakdown: {} } },
  ];
  const dossiersById = new Map([[idA, { packet: packetA, packetText: 'A' }]]);
  const badProvider = { name: 'groq', async rank() { throw new Error('Simulated outage'); } };
  const result = await rerankShortlist({
    brief,
    shortlistEntries: shortlist,
    dossiersById,
    strategy: 'ai',
    provider: badProvider,
  });
  assert.equal(result.run.strategyApplied, 'algorithm');
  assert.match(result.run.fallbackReason, /Simulated outage/);
  assert.equal(result.matches.length, 1);
});

test('rerank retains deterministic reasons when an otherwise valid AI match has no usable explanations', async () => {
  const row = { id: idA, career_path: brief.career_path, skills: ['React'], completions: 2, weekly_hours: 25 };
  const provider = {
    name: 'groq',
    async rank() {
      return { candidates: [{ developerId: idA, strengths: [], gaps: [], risks: [], explanations: [] }] };
    },
  };
  const result = await rerankShortlist({
    brief,
    shortlistEntries: [{ row, shortlist: { breakdown: {} } }],
    dossiersById: new Map([[idA, { packet: packetA }]]),
    strategy: 'hybrid',
    provider,
  });
  assert.equal(result.run.aiSucceeded, true);
  assert.ok(result.matches[0].reasons.includes('Career path matches ' + brief.career_path + '.'));
  assert.deepEqual(result.matches[0].candidateEvidence.matching.explanations, []);
});

test('Groq matching sends structured evidence without private profile or CV text', async (t) => {
  const oldKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'synthetic-credential';
  t.after(() => {
    if (oldKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = oldKey;
  });
  let payload;
  const provider = createGroqMatchingProvider({
    fetchImpl: async (_url, { body }) => {
      payload = JSON.parse(JSON.parse(body).messages[1].content);
      return Response.json({ choices: [{ message: { content: '{"candidates":[]}' } }] });
    },
  });
  const packet = {
    ...packetA,
    identity: { ...packetA.identity, firstName: 'PRIVATE_NAME' },
    cv: { present: true },
    demonstrated: {
      ...packetA.demonstrated,
      companyProjects: [{ id: 'delivery.evaluation:0', projectTitle: 'PRIVATE_PROJECT', score: 91 }],
    },
  };
  await provider.rank({ brief, items: [{ developerId: idA, packet, packetText: 'PRIVATE_CV', allowedEvidenceKeys: new Set() }] });
  assert.ok(!JSON.stringify(payload).includes('PRIVATE_'));
  assert.equal(payload.candidates[0].evidence.cvAvailable, true);
  assert.equal(payload.candidates[0].evidence.deliveries[0].score, 91);
});

test('duplicates and partial AI results fall back to four distinct candidates', async () => {
  const ids = [idA, idB, '00000003-aaaa-4444-8888-123456789012', '00000004-aaaa-4444-8888-123456789012'];
  const entries = ids.map(id => ({
    row: { id, skills: ['React'], career_path: 'Frontend Developer', weekly_hours: 20 },
    shortlist: { breakdown: {} },
  }));
  const dossiersById = new Map(ids.map(id => [id, { packet: packetA }]));
  const duplicate = { developerId: idA, dimensions: {}, strengths: [], gaps: [], risks: [], explanations: [] };
  const result = await rerankShortlist({
    brief, shortlistEntries: entries, dossiersById, strategy: 'hybrid',
    provider: { name: 'groq', rank: async () => ({ candidates: [duplicate, duplicate, duplicate, duplicate] }) },
  });
  assert.equal(result.run.executionStatus, 'fallback');
  assert.equal(new Set(result.matches.map(match => match.developerId)).size, 4);
});
