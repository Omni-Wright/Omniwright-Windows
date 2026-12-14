# Bundled design fonts

Inter and Inter Italic are distributed under the SIL Open Font License 1.1 in `OFL.txt`.

Source: Google Fonts, `ofl/inter`, commit `cc5661d43cd4f9aad5567033a8e15ca28dc35c86`.

- `Inter.ttf`: original `Inter[opsz,wght].ttf` (filename changed only).
- `Inter-Italic.ttf`: original `Inter-Italic[opsz,wght].ttf` (filename changed only).

The UI/UX editor uses two local fallback families from the same Google Fonts revision. Both are unmodified SIL Open Font License 1.1 variable fonts.

- [Noto Sans Devanagari](https://github.com/google/fonts/tree/cc5661d43cd4f9aad5567033a8e15ca28dc35c86/ofl/notosansdevanagari) is bundled as `NotoSansDevanagari.ttf` with `NotoSansDevanagari-OFL.txt`.
- [Noto Sans Arabic](https://github.com/google/fonts/tree/cc5661d43cd4f9aad5567033a8e15ca28dc35c86/ofl/notosansarabic) is bundled as `NotoSansArabic.ttf` with `NotoSansArabic-OFL.txt`.

The original font data is unmodified. The editor loads these bundled files into its own text engine before opening the workspace to editing. No system font installation or network font service is required.
