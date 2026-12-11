/** Browser name and version from the user agent; brand order matters because Edge and Opera also say Chrome. */
export function parseBrowser(ua: string): { name: string; version: string } {
  const pick = (re: RegExp) => ua.match(re)?.[1];
  const tests: [string, RegExp][] = [
    ['Edge', /Edg(?:e|A|iOS)?\/([\d.]+)/],
    ['Opera', /OPR\/([\d.]+)/],
    ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
    ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
    ['Safari', /Version\/([\d.]+).*Safari/],
  ];
  for (const [name, re] of tests) {
    const v = pick(re);
    if (v) return { name, version: v };
  }
  return { name: 'Unknown', version: '' };
}
