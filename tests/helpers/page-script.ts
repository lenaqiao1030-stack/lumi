/** P-30：页面唯一允许的脚本，是同源静态文件 /assets/lumi.js。 */
export const LUMI_SCRIPT = '<script src="/assets/lumi.js" defer></script>';

/** 去掉唯一允许的脚本标签后，页面不应再含任何 <script。 */
export function withoutLumiScript(html: string): string {
  return html.split(LUMI_SCRIPT).join("");
}
