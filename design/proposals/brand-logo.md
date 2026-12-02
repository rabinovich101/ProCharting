# Proposal: TradingVoo brand logo

- **Slug:** `brand-logo` (gallery page: `design/gallery/components/brand-logo.html`)
- **Date / author:** 2026-12-02 · Claude
- **Status:** drawn (three options; owner picks one)

## Purpose

The product moved to `tradingvoo.com` and is renamed TradingVoo. The current wordmark
(`app/procharts/public/procharts_logo_transparent_vector.svg`) spells "ProCharts" with a "P" mark,
and `app/favicon.ico` is the framework default (white triangle on a black disc). Both need a
TradingVoo replacement.

Where the logo shows:

- chart legend badge (`.chart-brand-logo`), scanner header, backtester header, admin shell
  (148 x 42) as an `<img>`;
- account menu chooser (`.account-brand`, 178 x 44) as a monochrome mask in `--text-strong`;
- browser tab (`favicon.ico`, 16 and 32);
- auth recovery pages: a 30px accent tile with one letter;
- mobile watchlist header: a 22px `brand` icon.

## Reference

No external reference. Constraint from the owner: the name is written `TradingVoo`. The mark must
not resemble TradingView's "TV" mark.

## Anatomy

- Mark: square, legible at 16px, one or two colors.
- Wordmark: `TradingVoo`, Rubik 700 (the chrome face), outlined to paths in the shipped SVG.
- Lockup: mark + wordmark, about 4:1, so it fits the existing 148 x 42 and 178 x 44 boxes.

## Options

| Option | Mark | Colors |
|---|---|---|
| A · Rising V | "V" whose right arm ends in an up arrow | the old logo's blue → cyan → teal gradient |
| B · Lime tile | dark "V" trend line on a rounded lime tile | `--accent`, `--accent-contrast`, `--text-strong` |
| C · Candle oo | the two "o" of "Voo" drawn as candles, the second one higher | `--text-strong`, `--accent` |

## States

Static artwork, no interactive states. Each option is drawn on `--surface-0` in both themes, at
lockup size, header size (42px), favicon size (32 and 16) and as the monochrome mask.

## Tokens

- Existing tokens consumed: `--accent`, `--accent-contrast`, `--text-strong`, `--surface-0`.
- **New tokens requested:** none for B and C. A keeps the three gradient stops of the old logo
  (`#2563EB`, `#0EA5E9`, `#14D9B0`) inside the artwork file only.

## Open questions

- Which option ships.
