import { sha256Buffer } from '../digest.js';
import { invalidateDeveloperDossier } from '../dossier/store.js';
import { persistCvExtraction } from './persist.js';
import { prepareCvExtraction } from './prepare.js';

async function loadCachedRow(client, fileId) {
  const { rows: [row] } = await client.query(
    `SELECT file_id, content_sha256, extraction_status, length(extracted_text)::int AS text_len
     FROM profile_cv_text WHERE file_id=$1`,
    [fileId],
  );
  return row || null;
}

/**
 * In-process sync (tests/scripts). Parsing happens via prepareCvExtraction (no long TX hold in HTTP flow).
 */
export async function syncCvExtractionForFile(client, { fileId, userId, buffer, mimeType, force = false }) {
  if (mimeType !== 'application/pdf') {
    const prepared = { sha256: sha256Buffer(buffer || Buffer.alloc(0)), status: 'unsupported', text: '', reusedPrior: false };
    await persistCvExtraction(client, { fileId, userId, prepared });
    return { skipped: false, status: 'unsupported' };
  }

  const sha256 = sha256Buffer(buffer);
  if (!force) {
    const cached = await loadCachedRow(client, fileId);
    if (cached?.content_sha256 === sha256) {
      return { skipped: true, status: cached.extraction_status, textLength: cached.text_len };
    }
  }

  const prepared = await prepareCvExtraction({ query: (sql, values) => client.query(sql, values) }, userId, buffer, mimeType);
  await persistCvExtraction(client, { fileId, userId, prepared });
  return {
    skipped: Boolean(prepared.reusedPrior),
    status: prepared.status,
    textLength: (prepared.text || '').length,
    reusedPrior: Boolean(prepared.reusedPrior),
  };
}

export async function applyCvUpload(client, userId, { fileId, prepared }) {
  const extraction = await persistCvExtraction(client, { fileId, userId, prepared });
  await invalidateDeveloperDossier(client, userId);
  return extraction;
}

export async function onCvFileRemoved(client, userId) {
  await invalidateDeveloperDossier(client, userId);
}

export { prepareCvExtraction, persistCvExtraction };