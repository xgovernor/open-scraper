export function expandUrlTemplate(template: string): string[] {
  const match = template.match(/\{(\d+)\.\.(\d+)\}/);
  if (!match) return [template];
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 50000) {
    throw new Error('Invalid URL range');
  }
  const urls: string[] = [];
  for (let i = start; i <= end; i++) urls.push(template.replace(match[0], String(i)));
  return urls;
}
