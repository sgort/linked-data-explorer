# DSO quality map: the nightly batch

The backend of **dso.open-regels.nl** (`packages/dso-map-site`), a public map of all 342 gemeenten
coloured by the quality profile of one DSO activity at a time. A nightly batch
stores the profiles in the LDE database; a static site reads them. DSO is never
called while somebody looks at the map.

The profile itself is described in
[`dso-activity-dossier.md`](dso-activity-dossier.md) §8. The batch calls the same
`buildDossier` and `profileDossier` as the Quality Profile tab.

## How it works

| Part                | Where                                                                |
| ------------------- | -------------------------------------------------------------------- |
| Activities profiled | `packages/backend/config/dso-map-activities.json`, changed by PR     |
| Gemeenten and OINs  | `packages/backend/config/dso-authorities.json`                       |
| Batch               | `services/dsoMap.service.ts`, SQL in `services/dsoMap.store.ts`      |
| Map states          | `services/mapCell.service.ts`                                        |
| Tables and view     | `dso_map_run`, `dso_map_item`, `dso_map_result`, `dso_map_latest`    |
| Public reads        | `GET /v1/dso/map/public/activities…`                                 |
| Start and follow    | `POST /v1/dso/map/runs`, `GET /v1/dso/map/runs/{id}`                 |
| Site                | `packages/dso-map-site`, see its README                              |
| Clock               | `services/dsoMap.timer.ts`                                           |
| Daily check         | `.github/workflows/dso-map-nightly.yml`, also to start a run by hand |

`dso-authorities.json` is the frontend's `dsoAuthorities.json`, copied because the
deployed backend holds `packages/backend` only. `npm run authorities:generate`
writes both, and a test fails when they differ.

**Matching.** An activity's URN differs per gemeente, so it is matched on its
name, normalised. No match is _not published_; two or more is _ambiguous_. A
gemeente whose activity list is cut off at the page cap (2000 activities) is
_failed_: a name cannot be proven absent on a partial list.

**One run at a time**, guarded by a PostgreSQL advisory lock. A run works through
its pending items. When App Service restarts halfway, the run stays `running`
with `active: false`; the same request on the same day resumes it. The timer and
the workflow do that by themselves. Any other request closes it as failed.

**When it runs.** The production backend starts the nightly run itself, at
`DSO_MAP_NIGHTLY_UTC`. Until three hours later it also starts a run that is still
due, and resumes one that a restart cut short. A run that failed is not repeated
before the next night. GitHub does not start it, because it starts scheduled
workflows hours late: our daily audit, over 70 days in the autumn of 2026, a median of
6.6 hours. App Service must keep the app awake, so **Always On** has to be on.

**Acceptance** has no nightly run: leave `DSO_MAP_NIGHTLY_UTC` empty there. It reads DSO
production too, so a nightly run would double our calls. To bring
https://acc.dso.open-regels.nl up to date, run `bash scripts/dso-map-run-acc.sh`, with
gemeente codes to limit it. It needs the secret of `lde-batch` in acceptance's Keycloak,
and refuses to run against production.

**The daily check.** `dso-map-nightly.yml` reads the public map once a day, and turns
red when last night's run did not store new data or when every gemeente failed. It
reads only what is public; the reason is in the backend log and in
`dso_map_run.error`. Its cron has to stay behind the three hours above: when
`DSO_MAP_NIGHTLY_UTC` changes, change the cron and the `270 minutes` in the check too.

**Failures.** A call to DSO that gets a server error or no answer is made once more,
after five seconds. When one step of a dossier still fails, the dimensions that depend
on it show as _incomplete_. A gemeente whose activity list or activity cannot be read
is `failed` for that run and shows its last successful result, marked with the date. A
run is `failed` only when it could not go on at all.

**Staying within DSO's limits** (`utils/dsoPace.ts`). DSO publishes limits per API: 14
calls per second for the RTR, 42 for Uitvoeren Gegevens and 200 for Omgevingsdocumenten
Presenteren. Its [fair use policy](https://developer.omgevingswet.overheid.nl/services/fair-use-policy/)
allows it to withdraw a key that overloads it, and the batch shares its key with the
rest of the LDE. So a run starts at most `DSO_MAP_MAX_PER_SECOND` calls per second, to
all these APIs together. When DSO answers 429, the whole run pauses for a minute, or
longer if `Retry-After` says so, and makes the call again. At the fourth refusal, or
when it has to wait more than three minutes, the run ends as `failed` and is not
resumed. The site then keeps showing the last completed run. Calls the LDE makes for
its users are not paced.

**Checking the SQL.** Unit tests mock the database. After changing the view or a
query, run `npm run test:dso-map-smoke` in `packages/backend` against a scratch
database; the script says how.

## Settings

Backend App Service, all optional. On production `DSO_MAP_NIGHTLY_UTC` is `01:17`, and
_Always On_ is on (Configuration → General settings):

| Setting                  | Default     | Meaning                                               |
| ------------------------ | ----------- | ----------------------------------------------------- |
| `DSO_MAP_NIGHTLY_UTC`    | —           | Time of the nightly run, `HH:MM` in UTC; empty is off |
| `DSO_MAP_CONCURRENCY`    | `2`         | Gemeenten worked on at the same time                  |
| `DSO_MAP_MAX_PER_SECOND` | `5`         | Calls per second, to all DSO APIs together            |
| `DSO_MAP_ROLE`           | `lde-batch` | Realm role that may start runs                        |
| `DSO_MAP_CLIENTS`        | `lde-batch` | Keycloak clients whose tokens are accepted for that   |
| `DSO_API_KEY_PROD`       | —           | Already set on PROD; the batch always asks production |

GitHub repository:

| Kind     | Name                      | Value                                          |
| -------- | ------------------------- | ---------------------------------------------- |
| Secret   | `DSO_MAP_CLIENT_SECRET`   | The Keycloak client's secret                   |
| Variable | `DSO_MAP_CLIENT_ID`       | Only when the client is not called `lde-batch` |
| Variable | `DSO_MAP_NIGHTLY_ENABLED` | `true` turns the daily check on; set it last   |

Keycloak, realm `ronl`, production. `scripts/keycloak-add-dso-map-client.sh` in
`ronl-business-api` creates all of it and prints the client secret:

- realm role `lde-batch`;
- confidential client `lde-batch`: service accounts on, standard flow and direct
  access grants off;
- the role `lde-batch` assigned to the client's service account;
- a mapper on the client itself, type _User Realm Role_, claim name
  `realm_access.roles`, multivalued, added to the access token. The LDE's other
  clients have the same one: the realm import defines its own client scopes, so
  the built-in `roles` scope cannot be counted on.

A person's `lde-author` token does not start runs, and the batch's token does not
open any author route.

## Dry run on production

One activity, concurrency 2, started by hand. It measures how long a run takes
and what it asks of DSO, before the nightly run is turned on. At most 342 activity
lists and one dossier per gemeente that publishes the activity.

**Before**

1. The backend release with the batch is on production: `/v1/health` names it, and
   `/v1/dso/map/public/activities` answers with one activity and `"datum": null`.
2. The Keycloak client, role and GitHub secret above exist.
   `DSO_MAP_NIGHTLY_UTC` is **not** set.
3. `DSO_MAP_CONCURRENCY` and `DSO_MAP_MAX_PER_SECOND` are unset, so 2 and 5. Only one activity is configured.
4. Pick a quiet moment, outside office hours if possible, and no deploy planned.

**Try three gemeenten first** (about a minute)

5. Actions → _DSO map nightly_ → Run workflow, with authorities
   `gm0361,gm0995,gm1708`.
6. Compare the result with the LDE, production, same date, Quality Profile tab, for
   both rule sets of each:

   ```bash
   curl -s "https://backend.linkeddata.open-regels.nl/v1/dso/map/public/activities/boom%20kappen%20of%20houtopstand%20vellen" \
     | jq '.data.authorities[] | {code, name, legalTraceability, ruleSets}'
   ```

   On 3 December 2026, Lelystad (gm0995) had 3/7 and 1/21 for decision naming, and
   Alkmaar (gm0361) 11/11 and 9/9. Stop here if the map and the LDE differ.

**Then all of them**

7. Run the workflow again with both fields empty. The log prints the counts every
   minute.
8. To stop it, restart the backend App Service, and cancel the workflow **first**,
   or it resumes the run.

**Write down**

- duration, from the run's `startedAt` and `finishedAt`;
- counts per status. Many `ambiguous` means the matching rule needs another look;
- failed gemeenten and why, from the database, since errors are not published:

  ```sql
  SELECT authority_code, match_count, error FROM dso_map_item
  WHERE run_id = '<run id>' AND status = 'failed';
  ```

- dossiers with failed steps, which show as _incomplete_:

  ```sql
  SELECT f->>'step' AS step, count(*) FROM dso_map_result, jsonb_array_elements(failures) f
  WHERE run_id = '<run id>' GROUP BY 1 ORDER BY 2 DESC;
  ```

- any `[DSO] too many requests` in the backend log, and whether the LDE itself stayed
  responsive.

**After**

9. Decide on `DSO_MAP_CONCURRENCY` and `DSO_MAP_MAX_PER_SECOND`, and tell DSO about
   the nightly run. Ask whether their limits are per key or for all users. The
   workflow stops watching after 350 minutes, so a run must stay well below that.
10. Turn on _Always On_, set `DSO_MAP_NIGHTLY_UTC` to `01:17`, and restart the app. The
    log says `nightly run is on`.
11. After the first night, set `DSO_MAP_NIGHTLY_ENABLED` to `true`.

To stop the nightly runs, remove `DSO_MAP_NIGHTLY_UTC` and restart the app. That also
stops a run under way.
