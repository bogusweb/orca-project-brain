// Inline icons, drawn like Lucide (24 unit box, round stroke), in the colour of their text.

const svg = (size: number, width: number, body: string, color = 'currentColor'): string =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`

export const icons = {
  search: () => svg(12, 2.2, '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 'var(--dim)'),
  refresh: () => svg(12, 2.2, '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'),
  chevronDown: () => svg(9, 3, '<path d="m6 9 6 6 6-6"/>'),
  chevronRight: () => svg(9, 3, '<path d="m9 6 6 6-6 6"/>'),
  back: () => svg(12, 2.2, '<path d="m15 6-6 6 6 6"/>'),
  close: () => svg(11, 2.2, '<path d="M18 6 6 18M6 6l12 12"/>'),
  external: () => svg(11, 2, '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M21 14v7H3V3h7"/>'),
  flag: () => svg(11, 2, '<path d="M4 22V4"/><path d="M4 4h13l-2 4 2 4H4"/>'),
  check: () => svg(12, 2.4, '<path d="M20 6 9 17l-5-5"/>'),
  trash: () => svg(12, 2, '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>'),
  copy: () => svg(11, 2, '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>'),
  download: () => svg(12, 2, '<path d="M12 3v12m0 0-4-4m4 4 4-4M4 21h16"/>'),
  bot: () => svg(13, 2, '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4M9 14h.01M15 14h.01"/>', 'var(--muted)'),
  play: () => svg(13, 2, '<path d="m6 4 14 8-14 8z"/>', 'var(--muted)'),
  /** The icon at the start of a thread row: what its group means. */
  waiting: (color: string) => svg(13, 2.2, '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>', color),
  working: (color: string) => svg(13, 2.2, '<path d="M21 12a9 9 0 1 1-6.2-8.6"/>', color),
  pullRequest: (color: string) =>
    svg(13, 2, '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-3"/>', color),
  idle: (color: string) => svg(13, 2, '<circle cx="12" cy="12" r="8" stroke-dasharray="3 3"/>', color)
}
