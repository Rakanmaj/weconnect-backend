import { z } from 'zod';

const labels = {
  codeQuality:'Code quality', requirementsUnderstanding:'Requirements understanding',
  communication:'Communication', deadlineAdherence:'Deadline adherence',
  problemSolving:'Problem solving', independence:'Independence',
};

export const platformDefaults = {
  weights: {codeQuality:20, requirementsUnderstanding:20, communication:15, deadlineAdherence:15, problemSolving:15, independence:15},
  commissionPercent:25,
  badgeInternalProjects:5,
  badgeCompanyEvaluations:2,
  badgeReliability:90,
  badgeProjectPerformance:80,
};

const percent = z.number().int().min(0).max(100);
const weights = Object.fromEntries(Object.keys(labels).map(key => [key,z.number().int().min(1).max(100)]));
export const platformSettingsSchema = z.object({
  version:z.number().int().min(1),
  weights:z.object(weights).refine(values=>Object.values(values).reduce((total,value)=>total+value,0)===100,'Rubric weights must add up to 100.'),
  commissionPercent:percent,
  badgeInternalProjects:z.number().int().min(0).max(100),
  badgeCompanyEvaluations:z.number().int().min(1).max(100),
  badgeReliability:percent,
  badgeProjectPerformance:percent,
});

export async function readSettings(client) {
  const {rows:[schema]}=await client.query("SELECT to_regclass('public.platform_settings_versions') IS NOT NULL AS available");
  if (!schema.available) return {version:1,...platformDefaults};
  const {rows:[current]}=await client.query('SELECT version,settings FROM platform_settings_versions ORDER BY version DESC LIMIT 1');
  return current ? {version:current.version,...current.settings} : {version:1,...platformDefaults};
}

export function evaluationRubric(settings) {
  return {version:settings.version,criteria:Object.entries(labels).map(([key,label])=>({key,label,weight:settings.weights[key]}))};
}
