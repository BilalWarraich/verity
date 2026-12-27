const STOPWORDS = new Set(
  (
    "a an and are as at be but by can do does for from has have how i if in into is it its " +
    "of on or our so that the their then there these this to was we what when where which " +
    "who why will with you your should would could my me after before about up out " +
    "doesn don isn aren wasn won just get gets got any all"
  ).split(" "),
);

/**
 * Split camelCase identifiers (alert names like PostgresReplicationLagHigh), lowercase,
 * split on non-alphanumerics, drop stopwords and apply a light suffix stemmer.
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  for (const raw of spaced.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 2 || STOPWORDS.has(raw)) continue;
    out.push(stem(raw));
  }
  return out;
}

/**
 * A deliberately tiny stemmer: enough to match "restarts"/"restarted"/"restarting"
 * without pulling in a dependency. It is not Porter, and the README says so.
 */
export function stem(word: string): string {
  if (word.length <= 4 || /^\d+$/.test(word)) return word;
  for (const suffix of ["ingly", "edly", "ing", "ies", "ied", "ed", "es", "ly", "s"]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      const base = word.slice(0, -suffix.length);
      return suffix === "ies" || suffix === "ied" ? `${base}y` : base;
    }
  }
  // Drop a final "e" so "acknowledge" and "acknowledged" share a stem.
  return word.endsWith("e") ? word.slice(0, -1) : word;
}
