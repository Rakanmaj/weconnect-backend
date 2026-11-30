import { PDFParse, PasswordException } from 'pdf-parse';
import { CV_STORED_TEXT_MAX, OCR_PER_PAGE_CHARS, OCR_TEXT_FLOOR } from './constants.js';

function normalizeWhitespace(text) {
  return String(text || '')
    .replace(/\u0000/g, '')
    .replace(/\s*--\s*\d+\s+of\s+\d+\s*--\s*/gi, ' ')
    .replace(/[\t\f\v]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function sanitizeForStorage(text) {
  return normalizeWhitespace(text).slice(0, CV_STORED_TEXT_MAX);
}

function isPasswordError(error) {
  if (error instanceof PasswordException) return true;
  const name = String(error?.name || '');
  const message = String(error?.message || '');
  return /password/i.test(name) || /password/i.test(message);
}

function expectedTextFloor(pages) {
  const count = Math.max(1, Number(pages) || 1);
  return Math.max(OCR_TEXT_FLOOR, count * OCR_PER_PAGE_CHARS);
}

/**
 * Extract plain text from a CV PDF buffer. Never throws — returns a status for persistence.
 * @returns {{ status: string, text: string, pages: number, reason?: string }}
 */
export async function extractPdfText(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5) {
    return { status: 'failed', text: '', pages: 0, reason: 'invalid_buffer' };
  }
  if (buffer.subarray(0, 5).toString() !== '%PDF-') {
    return { status: 'unsupported', text: '', pages: 0, reason: 'not_pdf' };
  }

  let parser;
  try {
    parser = new PDFParse({ data: buffer });
    const info = await parser.getInfo();
    const textResult = await parser.getText();
    const pages = Number(info?.total || textResult?.pages?.length || 0);
    const raw = normalizeWhitespace(textResult?.text || '');
    const floor = expectedTextFloor(pages);

    if (!pages) {
      return { status: raw.length ? 'ok' : 'empty', text: sanitizeForStorage(raw), pages: 0 };
    }

    if (raw.length >= floor) {
      return { status: 'ok', text: sanitizeForStorage(raw), pages };
    }

    if (raw.length === 0) {
      return { status: pages >= 1 ? 'ocr_required' : 'empty', text: '', pages, reason: 'no_text_layer' };
    }

    return {
      status: 'ocr_required',
      text: '',
      pages,
      reason: 'insufficient_text_for_page_count',
    };
  } catch (error) {
    if (isPasswordError(error)) {
      return { status: 'failed', text: '', pages: 0, reason: 'password_protected' };
    }
    const name = String(error?.name || '');
    if (name === 'InvalidPDFException' || /invalid pdf/i.test(String(error?.message || ''))) {
      return { status: 'failed', text: '', pages: 0, reason: 'invalid_pdf' };
    }
    return { status: 'failed', text: '', pages: 0, reason: 'parse_error' };
  } finally {
    try {
      await parser?.destroy();
    } catch {
      // ignore cleanup errors
    }
  }
}