import { fileURLToPath } from 'node:url';
import { cosineSimilarity } from './skill-catalog.js';

const model = 'Xenova/all-MiniLM-L6-v2';
const revision = '751bff37182d3f1213fa05d7196b954e230abad9';
let extractor;
let retryAfter = 0;

async function loadExtractor() {
  try {
    const { env, pipeline } = await import('@huggingface/transformers');
    env.cacheDir = fileURLToPath(new URL('../../../.local/models/', import.meta.url));
    return await pipeline('feature-extraction', model, { revision, dtype: 'q8', device: 'cpu' });
  } catch (error) {
    extractor = undefined;
    retryAfter = Date.now() + 60_000;
    throw error;
  }
}

export async function semanticMatchScores(brief, entries, dossiersById) {
  if (!entries.length || process.env.MATCHING_EMBEDDINGS === 'aliases' || Date.now() < retryAfter) return new Map();
  let timer;
  try {
    extractor ??= loadExtractor();
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Semantic matching timed out.')), 8000);
    });
    const score = async () => {
      const extract = await extractor;
      const briefText = [
        brief.career_path, ...(brief.skills || []), ...(brief.stack || []),
        brief.functional_requirements, brief.technical_requirements, brief.summary,
      ].filter(Boolean).join('. ').slice(0, 1200);
      const [query] = (await extract([briefText], { pooling: 'mean', normalize: true })).tolist();
      const scores = new Map();
      for (let offset = 0; offset < entries.length; offset += 8) {
        const batch = entries.slice(offset, offset + 8);
        const texts = batch.map(({ row }) => {
          const { identity, demonstrated, claimed } = dossiersById.get(row.id).packet;
          const skills = [...(demonstrated?.skills || []), ...(claimed?.skills || [])].slice(0, 30);
          return [identity?.careerPath, ...skills].filter(Boolean).join('. ').slice(0, 1200);
        });
        const vectors = (await extract(texts, { pooling: 'mean', normalize: true })).tolist();
        batch.forEach(({ row }, index) => scores.set(row.id, cosineSimilarity(query, vectors[index])));
      }
      return scores;
    };
    return await Promise.race([score(), deadline]);
  } catch {
    retryAfter = Date.now() + 60_000;
    return new Map();
  } finally {
    clearTimeout(timer);
  }
}
