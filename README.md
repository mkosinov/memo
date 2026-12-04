# Acceptance screenshots — GH #694 (gallery placeholder on the home page)

Not part of `main`: this branch only hosts the visual-acceptance evidence of
PR for #694 and can be deleted once the owner has looked at the images.

Produced 2026-12-04 by the temporary spec from the plan's Task 6, step 3
(`frontend/web/e2e/zz-gallery-694-shots.spec.ts`, not committed): the public
photos answer is substituted, the mobile viewport is 390×844.

- `band/` — the placeholder band itself (358×128): `empty` (no public photo:
  «Скоро здесь будут фотографии с наших мастер-классов», 2 lines), `loading`
  (the request is held: «Загружаем фото…», 1 line), `error` (the server
  answered 500: «Ошибка загрузки фотографий…», 1 line).
- `page/` — the whole page for the same three states (390×1144).
- `visual-compliance-report.md` — the visual-compliance gate report
  (`scripts/visual-compliance-check.sh`, exit 0: 2 automated checks passed,
  2 manual lines — the manual lines are the images above).

Computed styles in all three states: height 128px, background
rgb(244, 244, 246), border 1px dashed rgb(224, 224, 225), shadow, text 14px /
20px, colour rgb(85, 85, 85).
