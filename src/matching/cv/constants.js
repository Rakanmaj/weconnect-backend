/** Stored in profile_cv_text (matches DB CHECK). Model-facing cap is smaller in dossier builder. */
export const CV_STORED_TEXT_MAX = 100_000;
export const CV_MODEL_TEXT_MAX = 8_000;

/** Below this many printable chars (scaled by pages), treat as scan/OCR not meaningful text. */
export const OCR_TEXT_FLOOR = 28;
export const OCR_PER_PAGE_CHARS = 14;