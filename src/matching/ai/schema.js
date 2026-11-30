import { z } from 'zod';
import { RUBRIC_DIMENSIONS } from '../rubric.js';

const evidenceKey = z.string().min(1).max(120);
const bulletSchema = z.object({
  text: z.string().min(1).max(480),
  evidenceKeys: z.array(evidenceKey).min(1).max(12),
});

const gapSchema = z.object({
  text: z.string().min(1).max(480),
  evidenceKeys: z.array(evidenceKey).min(1).max(12),
  unknown: z.boolean().optional(),
});

const dimensionRecord = z.object(
  Object.fromEntries(RUBRIC_DIMENSIONS.map(key => [key, z.number().min(0).max(100).nullable().optional()])),
).partial();

export const aiCandidateSchema = z.object({
  developerId: z.string().uuid(),
  dimensions: dimensionRecord.optional(),
  strengths: z.array(bulletSchema).max(8).default([]),
  gaps: z.array(gapSchema).max(8).default([]),
  risks: z.array(bulletSchema).max(5).default([]),
  explanations: z.array(bulletSchema).max(6).default([]),
});

export const aiRankingResponseSchema = z.object({
  candidates: z.array(aiCandidateSchema).min(1).max(50),
});