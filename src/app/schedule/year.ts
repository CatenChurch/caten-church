/** 把設定檔的 `year:` 換成另一年；日期都寫成「月-日」，所以其他內容可以直接沿用。 */
export function yamlForYear(yaml: string, year: number) {
  return /^year:/m.test(yaml)
    ? yaml.replace(/^year:.*$/m, `year: ${year}`)
    : `year: ${year}\n${yaml}`;
}
