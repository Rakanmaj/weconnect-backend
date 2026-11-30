async function upsertCvText(client, { fileId, userId, sha256, status, text }) {
  await client.query(
    `INSERT INTO profile_cv_text(file_id, user_id, content_sha256, extracted_text, extraction_status, extracted_at)
     VALUES ($1,$2,$3,$4,$5,NOW())
     ON CONFLICT (file_id) DO UPDATE SET
       user_id=EXCLUDED.user_id,
       content_sha256=EXCLUDED.content_sha256,
       extracted_text=EXCLUDED.extracted_text,
       extraction_status=EXCLUDED.extraction_status,
       extracted_at=NOW()`,
    [fileId, userId, sha256, text, status],
  );
}

/** Persist prepared extraction inside an open transaction (no PDF parsing). */
export async function persistCvExtraction(client, { fileId, userId, prepared }) {
  if (!prepared) return { skipped: true };
  await upsertCvText(client, {
    fileId,
    userId,
    sha256: prepared.sha256,
    status: prepared.status,
    text: prepared.text || '',
  });
  return {
    skipped: Boolean(prepared.reusedPrior),
    status: prepared.status,
    textLength: (prepared.text || '').length,
    reusedPrior: Boolean(prepared.reusedPrior),
  };
}