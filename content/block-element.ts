export function isRenderedBlock(element: Element): boolean {
  const display = window.getComputedStyle(element).display;
  return /^(block|list-item|table-cell|table-caption|flow-root|flex|grid)/.test(display);
}
