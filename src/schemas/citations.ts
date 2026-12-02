function markerPattern(): RegExp {
  return /\[(s\d+)\]/g;
}

/** body 里按出现顺序去重后的 [sN] 来源 id。 */
export function sourceIdsInBody(body: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(markerPattern())) {
    const id = match[1];
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function bodyWithoutSourceMarkers(body: string): string {
  return body.replace(markerPattern(), "");
}
