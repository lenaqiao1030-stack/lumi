/** 产品里的地址和静态网站上的真实地址互相换算:/todos/x?dialog=y ⇄ <目录>?p=/todos/x%3Fdialog%3Dy */

const BASE = "http://lumi.invalid";

/** 换成产品里的绝对地址;别的网站返回 null。`?dialog=…` 这种相对写法按现在这一页算 */
export function productPath(href: string, here: string, origin = BASE): string | null {
  try {
    const url = new URL(href, BASE + here);
    if (url.origin !== BASE && url.origin !== origin) return null;
    return url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

/** 这一页对应产品里的哪一页;微信加的参数和不认识的参数都不管 */
export function pageOf(search: string): string {
  const raw = new URLSearchParams(search).get("p");
  if (raw === null || !raw.startsWith("/") || /^\/[/\\]/.test(raw)) return "/";
  return productPath(raw, "/")?.replace(/#.*$/s, "") ?? "/";
}

/** 只用查询参数,所以放在哪个目录都行 */
export function realHref(path: string): string {
  const [, page = "/", hash = ""] = /^([^#]*)(#.*)?$/s.exec(path) ?? [];
  return `?p=${encodeURIComponent(page).replace(/%2F/g, "/").replace(/%3A/g, ":")}${hash}`;
}
