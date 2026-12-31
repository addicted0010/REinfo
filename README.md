# RE Info · Real Estate Info

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

RE Info is a self-hosted web app for tracking **asking prices and rents in Tokyo**. It keeps dated observations in SQLite so you can see when a listing changed price, compare offers for the same apartment, and follow a building over time. The collectors currently cover **Shinagawa and Minato**.

The interface is available in Simplified Chinese and Japanese. You can switch languages at the bottom of the sidebar.

## Try it locally

Use a recent Node.js 24 release and npm. Node runs the TypeScript server directly.

```sh
git clone https://github.com/addicted0010/REinfo.git
cd REinfo
npm ci
npm run build
npm start
```

Open [127.0.0.1:4317](http://127.0.0.1:4317/). A fresh installation starts with an empty listing database. Collection is opt-in.

1. Open **导入资料 / データ取込** in the sidebar. Select [examples/listings.json](examples/listings.json), review the preview, and confirm.
2. Open the fictional Ōsaki rental. Its monthly asking rent falls from ¥280,000 to ¥265,000 across three observations. The second example shows how to record a sale listing with monthly dates. JSON amounts are whole yen.
3. Filter for **60–90 m²**, **2LDK or 3LDK**, and a **10-minute walk** to a station. Switch to the map to see the same selection. Add a maximum building age to narrow it further.

### Find a page by ID

Tap the ID at the top of a property page (for example, `RE-000123`) to copy it, then paste it into the tracker search box. Switching agents' offers keeps the same ID. After a merge, both original IDs still work. Rental and sale pages have separate IDs. Search for `NB-` IDs in the new-build tracker. IDs are local to your database.

### Search by train line and station

In **筛选 / 絞り込み**, open **线路与车站 / 沿線・駅**. Pick a line, then select one or more stations. You can also search by name or select all the displayed stops on a line. For example, select **JR山手線 → 大崎** and set a 10-minute walk. A listing qualifies if it reports a walk of at most 10 minutes to Ōsaki, even when another station is closer.

The picker shows stations in the current data. Multiple selections match any one station. Interchanges share a single selection across lines. See the [station catalog and sources](design/rail.md).

### Compare prices per m² in 3D

On the map, open **3D 单价 / 3D 単価** (requires WebGL). Choose sale prices (in units of ¥10,000/m²) or monthly rents (¥/m²) on the left. Each column rises from zero to the lowest asking price per m² at that point. A second segment extends to the highest price if it differs. Each map point keeps one column at every zoom level. Tap it to browse listings by building.

The timeline starts on the latest recorded day. Drag or press play to skip gaps and compare dates at the same scale, or pick a day on the calendar. For longer histories, switch between the last 30 days and the full timeline. Missing days stay blank. Listings without an area or location have no column.

Both maps match building names within the same ward and town subdivision on your device. The 3D view starts with **只看楼栋** (buildings only) enabled. It shows matched building outlines, property pins checked by name and location, and manual pins. The legend counts homes without a building match on the selected day. Clear the checkbox to include approximate locations in muted purple. The 2D view includes them by default. Open a marker to see how its location was determined. Building popups show coordinates and a link to view the point in Google Maps. A property pin can identify a building without an outline and may differ from its entrance or centre. In a 2D popup, tap the pin edit icon next to an ad to adjust its position. The correction applies to that ad in both maps, stays in this browser and can be reset.

Select one building in either map popup to search for a published property address or open **Google Maps** or **Yahoo!マップ** by building name and district. These manual links send a query only when clicked. Their results stay on the external site. `node scripts/map_search_queue.ts` writes matched building points to `.local/building-coordinates.csv` and unresolved searches to `.local/map-search.html`. The export excludes approximate and manual pins. The search list skips anonymous ads and titles that look like room numbers or advertising.

The local Codex task runs `npm run map:daily` at **12:30 Tokyo time** each day. It opens Google Maps in local Chrome only for new unresolved building names and unfinished searches. Once the building and district match, it saves the marker coordinates from the place URL to SQLite. See `.local/map-google-confirmed.csv` for saved groups and `.local/map-google-review.csv` for ambiguous cases. Cases awaiting review are skipped on subsequent runs. Use `npm run map:preview` for a read-only offline count.

For manual batches, run `node scripts/map_search_queue.ts --daily --next 80` to export up to 80 new or unfinished building searches to `.local/map-next.json`. Put only the `key` values you actually searched in a JSON array. Run `node scripts/map_search_queue.ts --checked keys.json --next 80` to record them and export the next batch. If midnight in Tokyo has passed, add `--assigned-day YYYY-MM-DD` using the exported `assignedDay` before reassigning the remaining names.

`--daily` and `--next` default to 1,800 building names per Tokyo day. This local policy leaves 20% headroom. The [search rate limiter](scripts/map_search_rate.ts) manages request spacing and cooldowns across workers. The list shows all outstanding assignments and how many can still be exported today. At the cap, `--next` writes an empty array. The next day's run picks up unfinished names. For manual runs, pass `--limit 50` to adjust the daily cap or `--all-pending` to lift it for that invocation.

`map_search_queue.ts` keeps assignments in `.local/map-review-days.json` and completed searches in `.local/map-checked-days.json`. It does not search external sites or schedule tasks.

## What you can track

| View | How it works |
| --- | --- |
| Listings and map | Search by building or station, save favorites, inspect price history, and attach photos and floor plans. Dashed markers indicate approximate locations. |
| Duplicate review | The app groups listings within each site before comparing across sites. Review starts with SUUMO. Compare any two ads in a suggested group or confirm the whole group. Each link can be undone and each ad keeps its own history. |
| New homes | Follow new condominium sales phases and detached houses separately. A project's advertised range may span multiple units. |
| Market and rent samples | Compare ward-level asking-price medians after filtering and grouping by unit. Explore a separate, attributed rental sample or run a rent-versus-buy calculation. |
| Collection status | Check each source's last run, coverage, failures, and the number of images waiting to download. |

The app uses the shortest reported direct walk to a station and estimates age from the advertised age when the completion month is unknown. A missing value excludes a listing only when you filter on that field. A listing disappearing from a search does not establish a sale or lease.

### Matching SUUMO listings

The app compares rentals and resales separately. It automatically groups listings in the same building when the floor, exact area and asking price on a shared observation date all match. Both listings must name the same building after normalization. A partial address is sufficient if the known ward, neighborhood and address numbers agree. Unit numbers are optional, but listings with different known unit numbers stay separate. This rule ignores layout, orientation, fees and ordinary differences in the drawings. Matching photos and floor plans cannot substitute for the four fields. Photos alone never trigger priority review.

Use the **疑似镜像** filter to review potentially mirrored floor plans by hand. Basic detection runs locally. For additional checks that account for scale and margins on macOS or Linux, run these commands from the project root with `uv`, then restart the server.

```sh
uv venv --python 3.11 .local/vision
uv pip install --python .local/vision/bin/python opencv-python-headless==5.1.0.95
```

## Optional collection

Start with the [source notes](design/sources.md) and check that your intended use is permitted by each provider. The collectors use public pages, apply per-host delays, and pause on access restrictions. Coverage can vary as pages change.

- **SUUMO** covers rentals, resale condominiums, new condominiums, and new detached houses. **TOWERS.SELECT** covers tower rentals and sales. **三井のリハウス** covers rentals.
- For **LIFULL HOME’S**, import a saved unit archive in HTML or enter observations manually.
- Open **Collection status → Collection settings** to choose automatic sources and listing types, set request intervals, and adjust SUUMO page and image limits. Changes apply to the next run. Set the daily detail or image limit to 0 to pause that work. Turning off a source preserves its history and queued images.
- Run `npm run collect` for a single pass. The default local image budget is 6,000 attempts per Tokyo day. Compressed source pages are kept for up to 30 days.
- Once both wards’ lists are complete, SUUMO rentals and resales share a default daily budget of 540 detail requests. The app reserves up to 120 for eligible rentals. It checks watched resales first, then groups where only one resale listing lacks a floor number. Groups with equally detailed addresses come first. Rentals follow, then groups with multiple missing floor numbers and other resales. Adjust both limits on the collection status page.
- The duplicate review page shows which groups lack floor plans or photos. Downloads prioritize plans and interior photos for those groups. New evidence triggers another comparison. The collector checks the listing identity before filling in the floor, building height in floors, orientation, photos, and floor plan. A redirect to a building page does not establish that a unit has sold. The collection status page estimates time to the first check of every active ad using up to seven days of new listings. It excludes the initial import, retries and image downloads.
- If SUUMO redirects an image request to a maintenance page, the collector waits one hour before resuming, then two hours if it happens again. A longer `Retry-After` takes precedence. After two restarts or at Tokyo midnight, unfinished jobs stay queued for the next run.
- On macOS, `npm run install-daily` installs a per-user LaunchAgent for **08:00 local time**. Use the Tokyo time zone, stay logged in, and keep storage available. After a reboot, start the web app again. See the [scheduler notes](design/architecture.md#每日采集) for details.

## Storage and access

| Setting | Default and behavior |
| --- | --- |
| Database | `.local/data/db/reinfo.sqlite`. For a separate database, set `REINFO_DATA_DIR` to a data directory. Changing directories leaves existing data in place. |
| Persistent storage | For an external disk, create `.local/storage.json` with an absolute `dataDir` and an optional macOS `volumeUUID`. The server and scheduled collector share this file. |
| Network | Loopback only on port `4317`. Optional LAN and Tailscale settings live in `.local/network.json`. See the [configuration fields](server/network.ts). Use `REINFO_LOCAL_ONLY=1` to force loopback. |

**Keep the server on trusted networks.** It uses HTTP and has no account login. Anyone with access can read and edit records. Opening the map requests tiles from the Geospatial Information Authority of Japan.

For a full backup, stop both the web app and collector and copy the database directory, or use SQLite's online backup. JSON export omits images, favorites, matching decisions, and new-home tracking. Keep private settings, databases, exports, and captured pages out of Git.

## Development and credits

Run `npm test` for the test suite. For development, run `npm run server` and `npm run dev` in separate terminals. The React frontend uses Vite to proxy API requests to Node. It uses Leaflet for 2D maps and loads MapLibre GL JS only in 3D.

The [architecture](design/architecture.md), [data sources and image credits](design/sources.md), and [rental sample notes](design/datasets.md) are in Chinese. The repository includes a public rental sample, map reference data, and two credited building photos. Local listing histories, captured media, and optional REINS report extracts are excluded.

The code is available under the [MIT License](LICENSE). Third-party data, map tiles, and photographs retain their respective terms.
