/** Deterministic provider for tests and offline CI. */
export const mockMatchingProvider = {
  name: 'mock',
  async rank({ items }) {
    return {
      candidates: items.map(item => ({
        developerId: item.developerId,
        dimensions: item.rubric.dimensions,
        strengths: Object.entries(item.rubric.evidenceByDimension)
          .filter(([, keys]) => keys?.length)
          .slice(0, 2)
          .map(([dimension, keys]) => ({
            text: `Demonstrated ${dimension} signals on record.`,
            evidenceKeys: keys.slice(0, 3),
          })),
        gaps: (item.rubric.unknowns || []).slice(0, 3).map(row => ({
          text: row.reason,
          evidenceKeys: [row.key],
          unknown: true,
        })),
        risks: [],
        explanations: [{
          text: `Rubric total ${item.rubric.totalScore}% from dossier evidence.`,
          evidenceKeys: (item.rubric.evidenceByDimension.requirementsFit || []).slice(0, 2)
            .length
            ? item.rubric.evidenceByDimension.requirementsFit.slice(0, 2)
            : [`unknown:${item.packet?.unknown?.[0]?.field || 'assessments'}`],
        }],
      })),
    };
  },
};