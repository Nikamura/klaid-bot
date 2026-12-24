import type { Logger } from "./utils/logger.ts";

/** Links with a protocol, and ones without it if a path follows the domain: "tiktok.com/x", but not "e.g" or "a.ts". */
const URL_PATTERN = /(?<![\w@./-])(?:https?:\/\/|(?=(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/[^\s<>"]))[^\s<>"]+/gi;

function toUrl(match: string): string[] {
  let text = match.replace(/[.,;:!?'*»”’\]}]+$/, "");
  // Keep a closing bracket that belongs to the link, as in "Film_(2020)".
  while (text.endsWith(")") && !text.includes("(")) text = text.slice(0, -1);
  if (!/^https?:/i.test(text)) text = `https://${text}`;

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return [];
  }
  const tracking = [...url.searchParams.keys()].filter((name) => /^utm_/i.test(name));
  for (const name of tracking) url.searchParams.delete(name);
  return [url.pathname === "/" && !url.search && !url.hash ? url.origin : url.href];
}

export function discoverUrls(
  logger: Logger,
  text: string,
  /**
   * If undefined, all URLs will be downloaded.
   */
  whitelist: undefined | string[],
): string[] {
  logger.debug("Received download command", { text });
  const urls = (text.match(URL_PATTERN) ?? [])
    .flatMap(toUrl)
    .filter((url) => whitelist?.some((allowedUrl) => url.includes(allowedUrl)) ?? true);
  const uniqueUrls = [...new Set(urls)];
  logger.debug("Found URLs", { uniqueUrls });
  return uniqueUrls;
}
