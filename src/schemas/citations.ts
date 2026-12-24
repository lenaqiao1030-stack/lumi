function markerPattern(): RegExp {
  return /\[(s\d+)\]/g;
}

const MARK_GROUP = /[[［【]\s*([sS]?\d{1,2}(?:\s*[,，、;；]?\s*[sS]\d{1,2}|\s*[,，、;；]\s*\d{1,2})*)\s*[\]］】]|[(（]\s*([sS]\d{1,2}(?:\s*[,，、;；]?\s*[sS]\d{1,2}|\s*[,，、;；]\s*\d{1,2})*)\s*[)）]/g;

/** 编号写得不标准、但一看就知道是哪个的,改成 [sN]：[1]、【s1】、[S1]、(s1)、[s1, s2]。对不对得上由核对的人看；没写编号的不补。 */
export function standardMarkers(text: string): string {
  return text.replace(MARK_GROUP, (_all, square: string | undefined, round: string | undefined) => [...(square ?? round ?? "").matchAll(/\d+/g)].map(([number]) => `[s${number}]`).join(""));
}

/** 单独一栏的编号：s1、S1、1、[s1]，一栏里写了几个就拆开；认不出的原样留着,核对时对不上 */
export function standardIds(raw: string): string[] {
  const found = sourceIdsInBody(standardMarkers(/^[[［【(（]/.test(raw.trim()) ? raw.trim() : `[${raw.trim()}]`));
  return found.length > 0 ? found : [raw];
}

/** 超过字数时截正文，编号一个不少，放在最后 */
export function fitMarked(body: string, max: number): string {
  if (body.length <= max) return body;
  const marks = sourceIdsInBody(body).map((id) => `[${id}]`).join("");
  return `${Array.from(bodyWithoutSourceMarkers(body)).slice(0, max - marks.length - 1).join("")}…${marks}`;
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
