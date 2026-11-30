-- Extend CV extraction status for scan/OCR cases.
BEGIN;

ALTER TABLE profile_cv_text DROP CONSTRAINT IF EXISTS profile_cv_text_extraction_status_check;
ALTER TABLE profile_cv_text ADD CONSTRAINT profile_cv_text_extraction_status_check
  CHECK (extraction_status IN ('ok', 'empty', 'failed', 'unsupported', 'ocr_required'));

COMMIT;