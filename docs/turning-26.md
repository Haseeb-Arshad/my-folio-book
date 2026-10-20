# Turning 26

The journal lives at `/26` in the existing React Router portfolio. It has its own layout and styles, without the portfolio navigation or custom cursor.

## Preview and content

Run `npm run dev` and open the local server's `/26` path. The page is in `app/routes/turning-26.tsx`; its stylesheet is `app/turning-26.css`.

The notebook intentionally starts empty. There are no sample essays presented as Haseeb's writing, and no new publishing backend has been added. Once the first thoughts are ready, replace the blank-page section with the supplied content. Individual post routes can be added under `/26` when needed.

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
