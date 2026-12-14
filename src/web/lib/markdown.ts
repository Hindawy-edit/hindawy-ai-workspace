/**
 * Inline Markdown for model answers: bold, code, [label](url) links and bare URLs.
 * Everything is escaped before any tag is added, and a link only survives when its
 * destination is http(s), so a model answer can never inject markup or a javascript: URL.
 */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function safeHref(href: string): string {
  return /^https?:\/\//i.test(href) ? href : "#";
}

const LINK = '<a href="';

export function renderInline(value: string): string {
  // Markdown links are swapped for placeholders first, so the bare-URL pass cannot wrap the
  // href of a link it has already built, and the placeholder survives the escaping passes.
  const links: string[] = [];
  const withLinks = escapeHtml(value).replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_m, label: string, href: string) => {
      links.push(LINK + safeHref(href) + '" target="_blank" rel="noreferrer noopener">' + label + "</a>");
      return "\uE000LINK" + (links.length - 1) + "\uE000";
    },
  );
  return withLinks
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(https?:\/\/[^\s<)]+)/g, LINK + '$1" target="_blank" rel="noreferrer noopener">$1</a>')
    .replace(/\uE000LINK(\d+)\uE000/g, (_m, i: string) => links[Number(i)] ?? "");
}
