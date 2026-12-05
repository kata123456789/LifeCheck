// Icons: Lucide (https://lucide.dev, ISC licence), loaded as a UMD script in index.html.
// icon("circle-check") returns an inline <svg> string, so it works inside template literals.
// If the CDN is unreachable it returns an empty, same-sized placeholder so layouts don't jump.

const toPascal = (name: string): string => name.replace(/(^|-)([a-z0-9])/g, (_: string, __: string, c: string) => c.toUpperCase());

interface IconOptions { size?: number; cls?: string; label?: string }

export function icon(name: string, { size = 20, cls = "", label = "" }: IconOptions = {}): string {
  const L = window.lucide;
  const node = L?.icons?.[toPascal(name)];
  const a11y = label ? `role="img" aria-label="${label}"` : `aria-hidden="true"`;
  if (!node || typeof L.createElement !== "function") {
    return `<span class="i ${cls}" style="width:${size}px;height:${size}px" ${a11y}></span>`;
  }
  const el = L.createElement(node);
  el.setAttribute("width", String(size));
  el.setAttribute("height", String(size));
  el.setAttribute("class", `i i-${name} ${cls}`.trim());
  if (label) { el.setAttribute("role", "img"); el.setAttribute("aria-label", label); }
  else el.setAttribute("aria-hidden", "true");
  return el.outerHTML;
}

/** Replace static <i data-icon="name" data-size="18"> placeholders (used in index.html). */
export function hydrateIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>("i[data-icon]").forEach((el) => {
    const tmp = document.createElement("span");
    tmp.innerHTML = icon(el.dataset.icon ?? "", { size: Number(el.dataset.size) || 20 });
    if (tmp.firstElementChild) el.replaceWith(tmp.firstElementChild);
  });
}
