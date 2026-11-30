import { sha256Buffer } from '../digest.js';
import { extractPdfText } from './extract-pdf.js';

/**
 * Parse CV bytes and/or reuse prior extraction for this user. No DB transaction required.
 */
export async function prepareCvExtraction(pool, userId, buffer, mimeType) {
  if (mimeType !== 'application/pdf') {
    return {
      sha256: sha256Buffer(buffer || Buffer.alloc(0)),
      status: 'unsupported',
      text: '',
      reusedPrior: false,
    };
  }

  const sha256 = sha256Buffer(buffer);
  const { rows: [prior] } = await pool.query(
    `SELECT extraction_status, extracted_text
     FROM profile_cv_text
     WHERE user_id = $1 AND content_sha256 = $2
     ORDER BY extracted_at DESC
     LIMIT 1`,
    [userId, sha256],
  );
  if (prior) {
    return {
      sha256,
      status: prior.extraction_status,
      text: prior.extraction_status === 'ok' ? String(prior.extracted_text || '') : '',
      reusedPrior: true,
    };
  }

  const parsed = await extractPdfText(buffer);
  return {
    sha256,
    status: parsed.status,
    text: parsed.status === 'ok' ? parsed.text : '',
    pages: parsed.pages,
    reason: parsed.reason,
    reusedPrior: false,
  };
}