/** Minimal valid PDFs for CV extraction tests (no external assets). */

export function pdfTextDocument(
  line = 'Senior software engineer with React, TypeScript, Node.js, and PostgreSQL delivery experience.',
) {
  const safe = String(line).replace(/[()\\]/g, ' ');
  const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
  const streamLen = Buffer.byteLength(stream, 'latin1');
  const parts = [
    '%PDF-1.4\n',
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n',
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n',
    '3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n',
    `4 0 obj<</Length ${streamLen}>>stream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n',
    'xref\n0 6\n0000000000 65535 f \n',
    'trailer<</Size 6/Root 1 0 R>>\nstartxref\n0\n%%EOF',
  ];
  return Buffer.from(parts.join(''), 'latin1');
}

/** Two pages, no text content — image-only placeholder (scanned heuristic). */
export function pdfScannedPlaceholder() {
  const parts = [
    '%PDF-1.4\n',
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n',
    '2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n',
    '3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Contents 5 0 R>>endobj\n',
    '4 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Contents 6 0 R>>endobj\n',
    '5 0 obj<</Length 0>>stream\nendstream\nendobj\n',
    '6 0 obj<</Length 0>>stream\nendstream\nendobj\n',
    'xref\n0 7\n0000000000 65535 f \n',
    'trailer<</Size 7/Root 1 0 R>>\nstartxref\n0\n%%EOF',
  ];
  return Buffer.from(parts.join(''), 'latin1');
}

export function pdfInvalidTrailer() {
  return Buffer.from('%PDF-1.4\nbroken content without proper structure\n%%EOF', 'latin1');
}

/** Legacy week2 stub — passes detectType but pdf.js rejects structure. */
export const legacyWeek2CvStub = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF');