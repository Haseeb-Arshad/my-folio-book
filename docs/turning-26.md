# Turning 26

The journal lives at `/26` in the existing React Router portfolio. It has its own layout and styles, without the portfolio navigation or custom cursor.

## Preview and content

Run `npm run dev` and open the local server's `/26` path. The page is in `app/routes/turning-26.tsx`; its stylesheet is `app/turning-26.css`.

Journal entries live in `app/data/turning-26.ts` and appear in full on `/26`. The first entry, “On turning twenty-six,” is dated 20 October 2026 and developed from Haseeb's own words, with a conversational tone that moves between appreciation and uncertainty. His unfinished sentence is omitted pending the continuation. Add future supplied entries to the same collection; no new publishing backend has been added. Individual post routes can be added under `/26` when needed.

Twelve decorative SVG leaves drift on desktop, with fewer leaves on narrow screens. The footer can pause and resume them. The animation also pauses in hidden tabs and follows the visitor's reduced-motion preference.

## Connect a subdomain later

For example, to make `turning26.haseebarshad.me` display this page:

1. Deploy the version of the existing portfolio that contains `/26`.
2. In that project's Vercel **Settings → Domains**, add the exact subdomain you want to use.
3. At the domain's authoritative DNS provider, add the CNAME (and any verification record) Vercel gives you. Use the actual target shown for this project.
4. Add a rewrite conditioned on that hostname, from `/` to `/26`. Keep the main portfolio's `/` route as it is. A rewrite keeps the subdomain in the address bar.
5. Verify HTTPS, direct navigation, refreshes, anchor links, and browser back/forward on the actual subdomain. Because this is a server-rendered React Router app, verify client hydration and navigation after the hosting rewrite too. If the framework receives the public `/` pathname instead of the rewritten `/26` pathname, handle the hostname in the application entry rather than relying only on a generic hosting rule.

Only the journal page is implemented here. No subdomain, DNS record, production deployment, or hosting rewrite is configured by this change. The exact domain can be chosen later.

Official references: [Vercel custom domains](https://vercel.com/docs/domains/set-up-custom-domain) and [Vercel rewrites](https://vercel.com/docs/routing/rewrites).
