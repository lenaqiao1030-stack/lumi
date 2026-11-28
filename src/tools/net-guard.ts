import { BlockList, isIPv4, isIPv6 } from "node:net";

const blockList = new BlockList();

blockList.addSubnet("127.0.0.0", 8, "ipv4");
blockList.addSubnet("10.0.0.0", 8, "ipv4");
blockList.addSubnet("172.16.0.0", 12, "ipv4");
blockList.addSubnet("192.168.0.0", 16, "ipv4");
blockList.addSubnet("169.254.0.0", 16, "ipv4");
blockList.addSubnet("0.0.0.0", 8, "ipv4");
blockList.addSubnet("100.64.0.0", 10, "ipv4");
blockList.addSubnet("224.0.0.0", 4, "ipv4");
blockList.addSubnet("240.0.0.0", 4, "ipv4");

blockList.addAddress("::1", "ipv6");
blockList.addAddress("::", "ipv6");
blockList.addSubnet("fc00::", 7, "ipv6");
blockList.addSubnet("fe80::", 10, "ipv6");
blockList.addSubnet("ff00::", 8, "ipv6");
// IPv4 映射地址（::ffff:0:0/96）按对应 IPv4 网段拦截，含十六进制与展开写法。
blockList.addSubnet("::ffff:127.0.0.0", 104, "ipv6");
blockList.addSubnet("::ffff:10.0.0.0", 104, "ipv6");
blockList.addSubnet("::ffff:172.16.0.0", 108, "ipv6");
blockList.addSubnet("::ffff:192.168.0.0", 112, "ipv6");
blockList.addSubnet("::ffff:169.254.0.0", 112, "ipv6");
blockList.addSubnet("::ffff:0.0.0.0", 104, "ipv6");
blockList.addSubnet("::ffff:100.64.0.0", 106, "ipv6");
blockList.addSubnet("::ffff:224.0.0.0", 100, "ipv6");
blockList.addSubnet("::ffff:240.0.0.0", 100, "ipv6");

export type UrlGuardResult =
  | { ok: true; url: URL }
  | { ok: false; message: string };

export function isIpLiteral(host: string): boolean {
  const address = host.trim();
  return isIPv4(address) || isIPv6(address);
}

export function isBlockedIp(ip: string): boolean {
  const address = ip.trim();
  if (isIPv4(address)) return blockList.check(address, "ipv4");
  if (isIPv6(address)) return blockList.check(address, "ipv6");
  return true;
}

export function validateFetchUrl(raw: string): UrlGuardResult {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, message: "URL 无效" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, message: "仅允许 http 或 https" };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, message: "URL 不能包含用户名或密码" };
  }
  const port =
    url.port === "" ? (url.protocol === "http:" ? 80 : 443) : Number(url.port);
  if (!Number.isInteger(port) || (port !== 80 && port !== 443)) {
    return { ok: false, message: "仅允许端口 80 或 443" };
  }
  if (url.hostname === "") {
    return { ok: false, message: "URL 缺少主机名" };
  }
  return { ok: true, url };
}
