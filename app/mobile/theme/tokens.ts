/** Native light palette mirrors the mobile roles in design/tokens.css. */
export const colors = {
  background: '#ffffff',
  foreground: '#20212b',
  muted: '#858585',
  divider: '#ebebed',
  selected: '#efeff0',
  positive: '#008577',
  negative: '#c62435',
  icon: '#111214',
  focus: '#2962ff',
  badgeInk: '#ffffff',
  scrim: 'rgba(0, 0, 0, 0.32)',
  badge: {
    red: '#be1230',
    cyan: '#119dce',
    teal: '#087b6c',
    blue: '#0804b8',
    green: '#249125',
    pale: '#eaf0f8',
    black: '#111214',
    orange: '#ff5900',
    purple: '#7660d7',
  },
} as const;

export const layout = {
  topbar: 48,
  tabs: 52,
  row: 60,
  badge: 36,
  inset: 16,
  gap: 12,
  bottomBar: 52,
  touch: 44,
  icon: 24,
  sheetRadius: 24,
  /** Corner of every sheet chip, tile, range pill and toolbar target. */
  chipRadius: 12,
  disabledOpacity: 0.45,
} as const;

export const typography = {
  label: 18,
  detail: 15,
  caption: 12,
  group: 14,
  sheetTitle: 20,
} as const;
