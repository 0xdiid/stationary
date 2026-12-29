# Stationary

**[Play it](https://0xdiid.github.io/stationary/)**

Hide and seek on real train timetables, in the browser. Someone is hiding at a station. You ask questions, ride real trains, and track them down on foot.

There is one new game a day, the same for everyone, and your first finish counts. Free play has every map, hiding, and links to challenge a friend.

    npm start        # then open http://localhost:8417
    npm test         # rules checked on every map you have
    npm run daily    # rewrites the year of daily games; run it after changing rules or data
    npm run balance  # bot plays hundreds of games and prints how the rules hold up

There is no build step and nothing to install. Any static host will serve it. The background map, photos and aerial imagery need an internet connection.

## Maps

| Map | Starts at | Stations | Quirk |
| --- | --- | --- | --- |
| New York City | Broadway Junction | 455 | Questions are cheaper at big transfer stations |
| Switzerland | Luzern | 1,714 | Radar is cheaper above 1,000 m |
| Ireland | Athlone | 215 | Questions are cheaper on board a train |
| Great Britain (local only) | Preston | 2,553 | One train in six runs late |

Great Britain is not in this repo or on the public site: its timetable licence does not allow redistribution. On localhost the map appears in the menu, and needs its data built first (see below).

## Where things are

- `src/maps.js`: every tuning number (distances, clock, card values, costs). Change one, then run `npm run balance`.
- `src/net.js`: timetable and routing. `src/game.js`: rules. `src/zone.js`: endgame. `src/bot.js`: computer seeker.
- `src/daily.js`: which game belongs to which day. `src/days.js`: the generated schedule, each game already played by the computer.
- `src/map.js`: map drawing. `src/main.js`: screens and input.
- `pipeline/`: rebuilds `data/` from raw sources.

## Refreshing or adding a map

    pipeline/fetch.sh
    cd pipeline && uv venv -p 3.12 .venv && uv pip install -p .venv pandas shapely osmium pyshp numpy scipy pillow
    .venv/bin/python build.py ch     # nyc, ch, ie or gb

A new map needs a timetable (GTFS), an OpenStreetMap extract, region outlines, an entry in `MAPS` in `build.py` and another in `src/maps.js`. Timetables are for Wednesday 20 January 2027.

## Data

- Timetables: MTA, NYC Ferry, NYC DOT, geOps (Swiss open transport data), Transport for Ireland, and, for the local-only British map, Rail Delivery Group via planarnetwork/gb-transit.
- Streets, places and track: © OpenStreetMap contributors (ODbL). Tiles: OpenFreeMap, OpenMapTiles.
- Regions: geoBoundaries, NYC Open Data. Coasts, lakes and borders: Natural Earth. Airports: OurAirports.
- Altitude: Terrain Tiles on AWS. Weather: Open-Meteo.
- Fonts: Overpass and Barlow Condensed (SIL Open Font License, texts in `vendor/`). Map library: MapLibre GL.
- Photos: Wikimedia Commons, credited in the game. Aerials: USGS, swisstopo, Sentinel-2 cloudless by EOX (non-commercial use only).

Inspired by Jet Lag: The Game's Hide + Seek. Not affiliated with it.
