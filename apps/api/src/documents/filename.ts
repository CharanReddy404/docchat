// Normalizes a filename to a key used to detect "a new version of the same
// document" (docs/LLD.md §6.1). Match is a proposal; the user always confirms.

const STRIP_TOKENS = [
  /^v\d+$/,
  /^rev\d+$/,
  /^version$/,
  /^copy$/,
  /^final$/,
  /^draft$/,
  /^\d+$/, // trailing "(1)" -> "1"
  /^\d{4}-\d{2}-\d{2}$/, // 2024-03-01
  /^\d{8}$/, // 20240301
  /^\d{2}[.-]\d{2}[.-]\d{4}$/, // 01.03.2024
];

export function normalizeNameKey(filename: string): string {
  let name = filename.toLowerCase().trim();
  name = name.replace(/\.[a-z0-9]{1,8}$/, ''); // drop extension
  name = name.replace(/[_\-.()]+/g, ' ').replace(/\s+/g, ' ').trim();

  let tokens = name.split(' ').filter(Boolean);
  // Repeatedly drop trailing version/date/copy tokens.
  let changed = true;
  while (changed && tokens.length > 1) {
    changed = false;
    const last = tokens[tokens.length - 1]!;
    if (STRIP_TOKENS.some((re) => re.test(last)) || last === 'version') {
      tokens = tokens.slice(0, -1);
      changed = true;
    }
  }
  return tokens.join(' ').trim() || name;
}
