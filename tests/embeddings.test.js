import test from 'node:test';
import assert from 'node:assert/strict';
import { cosineSimilarity, expandSkillTerms, textEmbeddingFromAliases } from '../src/matching/embeddings/skill-catalog.js';

test('skill embeddings produce stable vectors and cosine scores', () => {
  const reactBrief = textEmbeddingFromAliases('React dashboard with REST APIs');
  const reactDev = textEmbeddingFromAliases('react node.js express typescript');
  const again = textEmbeddingFromAliases('react node.js express typescript');
  assert.equal(cosineSimilarity(reactBrief, reactDev), cosineSimilarity(reactBrief, again));
  assert.ok(reactBrief.length === 64);
  assert.ok(reactBrief.some(value => value !== 0));
});

test('expandSkillTerms merges aliases for overlap scoring', () => {
  const terms = expandSkillTerms(['JavaScript', 'postgres']);
  assert.ok(terms instanceof Set);
  assert.ok(terms.has('javascript') || [...terms].some(t => t.includes('javascript')));
  assert.ok([...terms].some(t => t.includes('postgresql') || t.includes('sql') || t === 'postgres'));
});