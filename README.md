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

## What you can track

| View | How it works |
| --- | --- |
| Listings and map | Search by building or station, save favorites, inspect price history, and attach photos and floor plans. Approximate block locations use dashed markers. |
| Duplicate review | Compare addresses, room details, fees, floor plans, and photos. The app groups strong matches within each site before comparing across sites. Review starts with SUUMO. Compare any two ads in a suggested group or confirm the whole group. Each link can be undone and each ad keeps its own history. |
| New homes | Follow new condominium sales phases and detached houses separately. A project's advertised range may span multiple units. |
| Market and rent samples | Compare ward-level asking-price medians after filtering and grouping by unit. Explore a separate, attributed rental sample or run a rent-versus-buy calculation. |
| Collection status | Check each source's last run, coverage, failures, and the number of images waiting to download. |

The app uses the shortest reported direct walk to a station and estimates age from the advertised age when the completion month is unknown. A missing value excludes a listing only when you filter on that field. A listing disappearing from a search does not establish a sale or lease.

## Optional collection

Start with the [source notes](design/sources.md) and check that your intended use is permitted by each provider. The collectors use public pages, apply per-host delays, and pause on access restrictions. Coverage can vary as pages change.

- **SUUMO** covers rentals, resale condominiums, new condominiums, and new detached houses. **TOWERS.SELECT** covers tower rentals and sales. **三井のリハウス** covers rentals.
- For **LIFULL HOME’S**, import a saved unit archive in HTML or enter observations manually.
- Open **Collection status → Collection settings** to choose automatic sources and listing types, set request intervals, and adjust SUUMO page and image limits. Changes apply to the next run. Set the daily detail or image limit to 0 to pause that work. Turning off a source preserves its history and queued images.
- Run `npm run collect` for a single pass. The default local image budget is 6,000 attempts per Tokyo day. Compressed source pages are kept for up to 30 days.
- After price collection, SUUMO rentals and resale apartments share a default daily budget of 540 detail requests. Up to 120 go to priority rental candidates still listed that day, with watched and multi-ad groups first. Resale apartments can use the remaining budget. Adjust both limits on the collection status page.
- The duplicate review page shows which groups lack floor plans or photos. Downloads prioritize plans and interior photos for those groups. New evidence triggers another comparison. The collector checks the listing identity before filling in the floor, building height in floors, orientation, photos, and floor plan. A redirect to a building page does not establish that a unit has sold. The collection status page estimates time to the first check of every active ad using up to seven days of new listings. It excludes the initial import, retries and image downloads.
- On macOS, `npm run install-daily` installs a per-user LaunchAgent for **06:15 local time**. Use the Tokyo time zone, stay logged in, and keep storage available. After a reboot, start the web app again. See the [scheduler notes](design/architecture.md#每日采集) for details.

## Storage and access

| Setting | Default and behavior |
| --- | --- |
| Database | `.local/data/db/reinfo.sqlite`. For a separate database, set `REINFO_DATA_DIR` to a data directory. Changing directories leaves existing data in place. |
| Persistent storage | For an external disk, create `.local/storage.json` with an absolute `dataDir` and an optional macOS `volumeUUID`. The server and scheduled collector share this file. |
| Network | Loopback only on port `4317`. Optional LAN and Tailscale settings live in `.local/network.json`. See the [configuration fields](server/network.ts). Use `REINFO_LOCAL_ONLY=1` to force loopback. |

**Keep the server on trusted networks.** It uses HTTP and has no account login. Anyone with access can read and edit records. Opening the map requests tiles from the Geospatial Information Authority of Japan.

For a full backup, stop both the web app and collector and copy the database directory, or use SQLite's online backup. JSON export omits images, favorites, matching decisions, and new-home tracking. Keep private settings, databases, exports, and captured pages out of Git.

## Development and credits

Run `npm test` for the test suite. For development, run `npm run server` and `npm run dev` in separate terminals. The React and Leaflet frontend uses Vite to proxy API requests to Node.

The [architecture](design/architecture.md), [data sources and image credits](design/sources.md), and [rental sample notes](design/datasets.md) are in Chinese. The repository includes a public rental sample, map reference data, and two credited building photos. Local listing histories, captured media, and optional REINS report extracts are excluded.

The code is available under the [MIT License](LICENSE). Third-party data, map tiles, and photographs retain their respective terms.
