# docs

Read before changing the README, a picture or the guide. The checks named here run in `make check` (`make docs-check`).

- **The README is six pictures with a paragraph each,** an opening of at most 80 words, at most 600 words below it and no fenced block; `make docs-check` holds that (`scripts/readme-check.ts`).
- **Pictures are hand-written SVG in `docs/pictures/<name>.svg`** on class names, no colour and no font. `bun scripts/pictures.ts` writes the `.light.svg` and `.dark.svg` files (never edit those); a page shows the pair as `<picture>`; `docs-check` fails on a stale file and on a Mermaid fence in tracked Markdown. A label that names a state, outcome, count, reason or loop carries a `data-*` marker, and `--check` holds it against the contract's lists (`scripts/pictures.ts`).
- **`docs/product.md` opens with the seven `model-*` pictures,** which draw only what is built: a change that adds or removes a part redraws its picture.
- **The guide is one page per README picture, `running.md` and a generated reference.** A list lives in the reference
  (`docs/guide/reference/`, written by `bun scripts/guide-reference.ts`, with the README's sections on the start page)
  and a page links there. A box leads to its section by `<a data-to="page#section">` in the picture's SVG source.
- **llms.txt** (`docs/guide/.vitepress/llms.ts`) is written at build end from project.yaml's `about` record and the page lists of `config.ts`: a page added to a list is in it, with no other edit.
- **A guide page names a file,** never a line or a quoted block of code: `scripts/guide-links.ts` fails a line anchor.
