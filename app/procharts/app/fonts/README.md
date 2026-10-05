# Bundled fonts

The root layout uses `next/font/local` so development and production builds do not fetch
Google Fonts CSS or font files. Next hashes, preloads, and serves these assets from
`/_next/static/media/`. The full normal variable fonts retain all upstream glyphs; Rubik
is exposed at the design system's 400–700 weights and Geist/Geist Mono at 100–900.

Source: [google/fonts at 6e8069ff8ba3dab2a397fb30e7fbd243aba9b57a](https://github.com/google/fonts/tree/6e8069ff8ba3dab2a397fb30e7fbd243aba9b57a/ofl).
Each font's SIL Open Font License 1.1 and copyright notice is included beside it.

| Local file | Upstream path | Version | License |
| --- | --- | --- | --- |
| `rubik-variable.woff2` | `ofl/rubik/Rubik[wght].ttf` | 2.300 | `rubik-OFL.txt` |
| `geist-variable.woff2` | `ofl/geist/Geist[wght].ttf` | 1.800 | `geist-OFL.txt` |
| `geistmono-variable.woff2` | `ofl/geistmono/GeistMono[wght].ttf` | 1.701 | `geistmono-OFL.txt` |

## Reproduction

Download the TTF and OFL.txt files from the pinned commit. Convert each TTF with
fontTools 4.66.1 and Brotli 1.2.0 in a temporary environment; these are not app dependencies.
No subsetting or font design changes are applied:

```python
from fontTools.ttLib import TTFont

font = TTFont(source_path, recalcTimestamp=False)
font.flavor = 'woff2'
font.save(output_path)
```

SHA-256 values for auditing updates:

| Font | Source TTF | Bundled WOFF2 |
| --- | --- | --- |
| Rubik | `1b3a7437ba2af80e465e773ed60c5036d1ba6ace492d89046dbcf18fb31e4e88` | `8358f0a47ba7922be1c6c6ee17d6ed2acbf914ab0726126ef6764033c26cadf2` |
| Geist | `73894e0448cae90a92b6c2f8732b7bb9acb7b94c418bff559dad4a18e1de9659` | `2ffebe993e969069a9789d15164b7715d42491b5835516c5e3b935d5f81b05f1` |
| Geist Mono | `d00e590b8eb3a59acc329b2d044fd143ae935090b7da33199ebee27cc7de8196` | `09853cd11045cf50e8ac07faf08bd5420f181b924f4c65b93b8ee49259a03734` |
