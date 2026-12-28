#!/bin/bash
# Downloads every raw source into pipeline/raw (about 3.5 GB). Safe to re-run; finished files are skipped.
cd "$(dirname "$0")" && mkdir -p raw && cd raw
get(){ [ -s "$1" ] && return; curl -sfL --retry 3 -C - -A "gtfs-fetch/1.0" -o "$1.part" "$2" && mv "$1.part" "$1" && echo "ok $1" || echo "FAIL $1"; }
gb(){ get "$1" "$(curl -s "https://www.geoboundaries.org/api/current/gbOpen/$2/" | sed -n 's/.*"simplifiedGeometryGeoJSON": "\([^"]*\)".*/\1/p')"; }
GF=https://download.geofabrik.de/europe
NE=https://naciscdn.org/naturalearth/10m
get ch.zip https://gtfs.geops.ch/dl/gtfs_train.zip &
get nyc_subway.zip https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip &
get nyc_ferry.zip https://nycferry.connexionz.net/rtt/public/utility/gtfs.aspx &
get ie_rail.zip https://www.transportforireland.ie/transitData/Data/GTFS_Irish_Rail.zip &
get ie_luas.zip https://www.transportforireland.ie/transitData/Data/GTFS_LUAS.zip &
get gb.zip https://github.com/planarnetwork/gb-transit/releases/latest/download/gtfs-national-rail-only.zip &
get ch.osm.pbf $GF/switzerland-latest.osm.pbf &
get ie.osm.pbf $GF/ireland-and-northern-ireland-latest.osm.pbf &
get gb.osm.pbf $GF/great-britain-latest.osm.pbf &
get nyc.osm.pbf https://download.bbbike.org/osm/bbbike/NewYork/NewYork.osm.pbf &
get nyc_adm1.geojson "https://data.cityofnewyork.us/resource/gthc-hcne.geojson" &
gb ch_adm1.geojson CHE/ADM1 & gb ch_adm2.geojson CHE/ADM2 &
gb ie_adm1.geojson IRL/ADM1 &
gb gb_adm1.geojson GBR/ADM1 & gb gb_adm2.geojson GBR/ADM2 &
get ne_coast.zip $NE/physical/ne_10m_coastline.zip &
get ne_lakes.zip $NE/physical/ne_10m_lakes.zip &
get ne_borders.zip $NE/cultural/ne_10m_admin_0_boundary_lines_land.zip &
wait
get nyc_siferry.zip http://www.nyc.gov/html/dot/downloads/misc/siferry-gtfs.zip
get airports.csv https://davidmegginson.github.io/ourairports-data/airports.csv
get ne_lakes_eu.zip $NE/physical/ne_10m_lakes_europe.zip
