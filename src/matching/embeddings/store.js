import { createHash } from 'node:crypto';
import { EMBEDDING_DIM, EMBEDDING_MODEL, cosineSimilarity, textEmbeddingFromAliases } from './skill-catalog.js';

function digest(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

function briefEmbeddingInput(brief) {
  return [
    brief.career_path || '',
    ...(brief.skills || []),
    ...(brief.stack || []),
    brief.summary || '',
    brief.context_text || '',
  ].join('\n');
}

function developerEmbeddingInput(packet) {
  const claimed = packet?.claimed?.skills || [];
  const demonstrated = packet?.demonstrated?.skills || [];
  const bio = packet?.claimed?.bio || '';
  const path = packet?.identity?.careerPath || '';
  const goals = packet?.claimed?.careerGoals || '';
  return [path, ...demonstrated, ...claimed, bio, goals].join('\n');
}

export function buildBriefEmbedding(brief) {
  const input = briefEmbeddingInput(brief);
  return { model: EMBEDDING_MODEL, inputDigest: digest(input), embedding: textEmbeddingFromAliases(input) };
}

export function buildDeveloperEmbedding(packet) {
  const input = developerEmbeddingInput(packet);
  return { model: EMBEDDING_MODEL, inputDigest: digest(input), embedding: textEmbeddingFromAliases(input) };
}

export async function persistBriefEmbedding(client, projectId, brief) {
  const row = buildBriefEmbedding(brief);
  await client.query(
    `INSERT INTO project_brief_embeddings(project_id,model,input_digest,embedding)
     VALUES($1,$2,$3,$4)
     ON CONFLICT(project_id,model,input_digest) DO UPDATE SET embedding=EXCLUDED.embedding,created_at=NOW()`,
    [projectId, row.model, row.inputDigest, row.embedding],
  );
  return row;
}

export async function persistDeveloperEmbedding(client, developerId, packet) {
  const row = buildDeveloperEmbedding(packet);
  await client.query(
    `INSERT INTO developer_match_embeddings(developer_id,model,input_digest,embedding)
     VALUES($1,$2,$3,$4)
     ON CONFLICT(developer_id,model,input_digest) DO UPDATE SET embedding=EXCLUDED.embedding,created_at=NOW()`,
    [developerId, row.model, row.inputDigest, row.embedding],
  );
  return row;
}

export function embeddingSimilarityForMatch(brief, packet) {
  const a = buildBriefEmbedding(brief).embedding;
  const b = buildDeveloperEmbedding(packet).embedding;
  return cosineSimilarity(a, b);
}

export function embeddingStatus() {
  return { ready: true, model: EMBEDDING_MODEL, dimensions: EMBEDDING_DIM };
}