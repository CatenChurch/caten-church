import { describe, expect, it } from 'vitest';
import { loadYaml } from '../../src/schedule/config';
import { yamlForYear } from '../../src/app/schedule/year';

const YAML = `year: 2027
roles:
  - name: 司會
    pool: [王小明, 李小華]
rules: []
`;

describe('yamlForYear', () => {
  it('swaps only the year line, keeping the rest of the settings', () => {
    const out = yamlForYear(YAML, 2026);
    expect(out).toBe(YAML.replace('year: 2027', 'year: 2026'));
    expect(loadYaml(out).year).toBe(2026);
  });

  it('adds a year line when the settings have none', () => {
    expect(yamlForYear('rules: []\n', 2026)).toBe('year: 2026\nrules: []\n');
  });
});
