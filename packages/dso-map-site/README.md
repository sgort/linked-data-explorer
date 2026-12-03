# dso-map-site

The public site behind **dso.open-regels.nl**: a map and a table of all gemeenten,
showing one dimension of the quality profile of one DSO activity at a time. The
data comes from the LDE backend, which fills it every night;
[`docs/dso-map.md`](../../docs/dso-map.md) describes that part.

Plain TypeScript, OpenLayers and Tailwind, built with Vite. No sign-in, no cookies,
no analytics, no background map and no requests to third parties.

## Rules it keeps

- **It shows, it does not calculate.** The state and value of every cell come from
  the backend. There is no overall score, and the two rule sets are never added up.
- **No value is not zero.** Each reason for having no value has its own pattern on
  the map and its own words in the table. The site adds one state to the six of the
  backend, _Nog geen gegevens_, for a gemeente no run has covered.
- **Colour is never the only carrier.** The table has every value as text, and the
  whole page works with the keyboard.

## Where things are

| File                                            | What it does                                               |
| ----------------------------------------------- | ---------------------------------------------------------- |
| `src/app.ts`                                    | The page: loading, state, redrawing                        |
| `src/model.ts`                                  | Dimensions, states, texts, the ramp, sorting, searching    |
| `src/urlState.ts`                               | Pickers and selection in the query string                  |
| `src/map.ts`                                    | The OpenLayers map; `src/mapStyle.ts` decides how it looks |
| `src/legend.ts`, `src/table.ts`, `src/panel.ts` | The other parts of the page                                |
| `public/staticwebapp.config.json`               | Headers, the Content-Security-Policy among them            |

The policy allows no inline styles, so styles that depend on data are set through
`element.style`, never through a `style` attribute.

## Which backend

The host name decides, as in `packages/ropa-site`:

| Served on                   | Backend                                         | Links to                                |
| --------------------------- | ----------------------------------------------- | --------------------------------------- |
| `localhost` or `127.0.0.1`  | `http://localhost:3001`                         | `http://localhost:3000`                 |
| a host starting with `acc.` | `https://acc.backend.linkeddata.open-regels.nl` | `https://acc.linkeddata.open-regels.nl` |
| anything else               | `https://backend.linkeddata.open-regels.nl`     | `https://linkeddata.open-regels.nl`     |

A pull-request preview has an `azurestaticapps.net` host, so it reads production.

## Which build

The top of the page says which build it is: host, LDE release, commit and run number.
The release comes from the root `package.json`, since this package stays at `0.0.0`. The
deploy workflows pass the commit and the run; without them it says _local build_.

## Social card

What a shared link looks like. `og/og-prod.html` and `og/og-acc.html` hold the title and
the tags, `public/og-*.png` the images. `DSO_SITE_ENV` (`prod` or `acc`, default `prod`)
picks the set at build time, since crawlers run no JavaScript. Both workflows check that
the built page names the image on their own host. Acceptance, and with it every
pull-request preview, is `noindex`.

The images are exports of a design: replace them, do not edit them. The map on them is an
illustration, not results.

## Local development

```bash
npm run dev --workspace=packages/dso-map-site    # http://localhost:5501
npm test --workspace=packages/dso-map-site
```

## Every January

Municipal mergers take effect on 1 January, so once CBS has published the new year:

1. `npm run authorities:generate`
2. `npm run boundaries:generate -- <year>`, which stops when the two do not match
3. set `BOUNDARY_YEAR` in `src/main.ts`, and remove the previous year's file.

A gemeente that merged keeps its results. It has no boundary any more, so it is in
the table only.

## Deployment

`azure-dso-map-site-acc.yml` deploys acceptance on a push to `acc`;
`promote-to-production.yml` deploys production, after the backend. Both build on the
runner and upload `dist`. Each needs its own Azure Static Web App, with its token in
`AZURE_STATIC_WEB_APPS_API_TOKEN_DSO_MAP_ACC` or `…_PROD`. Without the token the
workflow still builds and tests, and deploys nothing.
