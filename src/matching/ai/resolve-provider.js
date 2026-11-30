import { matchingConfig } from '../config.js';
import { createGroqMatchingProvider } from './providers/groq.js';
import { mockMatchingProvider } from './providers/mock.js';

export function resolveMatchingProvider(name = process.env.MATCHING_PROVIDER || 'groq') {
  const choice = String(name || '').toLowerCase();
  if (choice === 'mock') return mockMatchingProvider;
  const cfg = matchingConfig();
  if (choice === 'groq' && process.env.GROQ_API_KEY) {
    return createGroqMatchingProvider({ model: cfg.aiModel, timeoutMs: cfg.aiTimeoutMs });
  }
  return mockMatchingProvider;
}