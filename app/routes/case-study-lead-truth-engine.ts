/* The Lead Truth Engine case study is a self-contained interactive essay
   (written with the folio skill), not a block-rendered page. Its source is
   case-studies/lead-truth-engine/index.html; build it with
   `python <folio>/scripts/build.py index.html -o index.dist.html`.
   This static route outranks `work/:slug`, so the link stays the same. */
import html from "../../case-studies/lead-truth-engine/index.dist.html?raw";

export function loader() {
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}
