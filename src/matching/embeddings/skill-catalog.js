/** Canonical skills and aliases for embedding / fuzzy skill overlap (local, no external API). */

export const SKILL_ALIASES = {
  javascript: ['javascript', 'js', 'ecmascript', 'typescript', 'ts'],
  react: ['react', 'react.js', 'reactjs', 'jsx', 'next.js', 'nextjs'],
  node: ['node', 'node.js', 'nodejs', 'express', 'nestjs'],
  postgresql: ['postgresql', 'postgres', 'sql', 'psql', 'relational'],
  css: ['css', 'tailwind', 'styling', 'sass', 'scss'],
  rest: ['rest', 'rest api', 'rest apis', 'http api', 'apis'],
  python: ['python', 'django', 'flask'],
  java: ['java', 'spring', 'spring boot'],
};

const DIM = 64;

function hashToken(token) {
  let h = 2166136261;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic bag-of-aliases embedding (pretrained-style fixed space). */
export function textEmbeddingFromAliases(text) {
  const vec = new Float64Array(DIM);
  const raw = String(text || '').toLowerCase();
  const tokens = raw.split(/[^a-z0-9+#.]+/).filter(Boolean);
  for (const token of tokens) {
    const h = hashToken(token);
    const idx = h % DIM;
    const sign = h & 1 ? 1 : -1;
    vec[idx] += sign * (1 + (h % 7) / 10);
  }
  for (const [canonical, aliases] of Object.entries(SKILL_ALIASES)) {
    if (aliases.some(alias => raw.includes(alias))) {
      const h = hashToken(canonical);
      const idx = h % DIM;
      vec[idx] += 1.5;
    }
  }
  let norm = 0;
  for (let i = 0; i < DIM; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  return [...vec].map(v => v / norm);
}

export function cosineSimilarity(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Math.max(0, Math.min(1, dot));
}

export function expandSkillTerms(skills = []) {
  const set = new Set();
  for (const skill of skills) {
    const key = String(skill).trim().toLowerCase();
    if (!key) continue;
    set.add(key);
    for (const [, aliases] of Object.entries(SKILL_ALIASES)) {
      if (aliases.some(alias => key === alias || key.includes(alias) || alias.includes(key))) {
        for (const alias of aliases) set.add(alias);
      }
    }
  }
  return set;
}

export const EMBEDDING_MODEL = 'weconnect-skill-v1';
export const EMBEDDING_DIM = DIM;