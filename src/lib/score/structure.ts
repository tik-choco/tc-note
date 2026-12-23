const STRUCTURE_CHECKS = [
  { id: "abstract", words: /\babstract\b|要旨|概要|摘要/i, heading: /^(?:abstract|要旨|概要|摘要)(?=\s*[:：.]|$)/i },
  { id: "method", words: /\bmethods?\b|\bmethodology\b|\bapproach\b|提案手法|手法|方法/i, heading: /^(?:(?:materials and )?methods?|methodology|(?:proposed |our )?approach|提案手法|研究方法|実験方法|手法|方法)(?=\s*[:：.]|$)/i },
  { id: "results", words: /\bexperiments?\b|\bevaluation\b|\bresults\b|実験|評価|結果/i, heading: /^(?:experiments?|(?:experimental )?results|(?:experimental )?evaluation|実験結果|実験|評価|結果)(?:\s+and discussion|と考察)?(?=\s*[:：.]|$)/i },
  { id: "limitations", words: /\blimitations?\b|threats to validity|\bfuture work\b|限界|課題|今後/i, heading: /^(?:limitations?|threats to validity|future work|限界|(?:今後の)?課題)(?:\s+and future work|と今後の課題)?(?=\s*[:：.]|$)/i },
  { id: "references", words: /\breferences\b|\bbibliography\b|参考文献|引用文献/i, heading: /^(?:references|bibliography|参考文献|引用文献)(?=\s*[:：.]|$)/i },
  { id: "artifacts", words: /github\.com|gitlab\.|zenodo|huggingface\.co|osf\.io|code (?:is |will be )?(?:publicly )?available|ソースコード|公開して/i },
] as const;

export const STRUCTURE_IDS = STRUCTURE_CHECKS.map(check => check.id);

const REPO_URL = /(?:https?:\/\/)?\b(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)\/[\w.-]+\/[\w.-]+/i;
const CODE_URL = /(?:\b(?:source code|code repository|(?:our |the )?code (?:is )?(?:publicly )?available)|ソースコード|コード(?:を|の)?公開)[^\n。]{0,120}https?:\/\/\S+/i;

export function checkPdfStructure(text: string): boolean[] {
  const normalized = text.normalize("NFKC");
  const headings = normalized.split(/\r?\n/).map(line =>
    line.trim().replace(/^(?:#{1,6}\s*|第\s*\d+\s*[章節]\s*|(?:\d+(?:\.\d+)*|[IVX]+)[.)、]?\s+)/iu, "").trim(),
  );
  return STRUCTURE_CHECKS.map(check => "heading" in check
    ? headings.some(heading => check.heading.test(heading))
    : REPO_URL.test(normalized) || CODE_URL.test(normalized));
}

/** The original paper score uses text signals, including mentions outside headings. */
export function scoringStructure(text: string): boolean[] {
  return STRUCTURE_CHECKS.map(({ words }) => words.test(text));
}
