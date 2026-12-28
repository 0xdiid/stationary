// Per-map tuning. Distances in metres, clock in seconds since midnight, card values in minutes.
// aerial.close: extra zoom levels the source has for street-corner shots; left out where imagery is too coarse for one.
const MI = 1609.344, KM = 1000, H = 3600
const ask = (rs, u) => rs.map((r) => r * u)

export const MAPS = {
  nyc: {
    name: 'New York City', size: 'Small', unit: 'mi', start: 'Broadway Junction', why: 'the middle of the five boroughs, in Bushwick',
    blurb: 'Every subway line plus the ferries. Trains come every few minutes, so you win on questions, not patience.',
    quirk: { id: 'hub', name: 'Transfer hub', text: 'Questions asked at a station with 4 or more lines cost one card less.' },
    hideAt: 9 * H, seekAt: 9.75 * H, deadline: 14 * H, change: 90, search: 5, perBit: 9, cards: [2, 4, 6, 8, 12], stuck: 8, reply: 6,
    radar: ask([0.5, 1, 2, 3, 5, 10], MI), thermo: 0.5 * MI, reach: [15, 30, 45],
    match: ['adm:borough', 'direct', 'poi:airport', 'poi:zoo', 'poi:stadium'], measure: ['elev', 'busy', 'name', 'poi:airport'],
    tentacle: [['university', 3 * MI], ['museum', 1.5 * MI], ['hospital', 3 * MI]],
    photo: ['street', 'aerial', 'board'],
    aerial: { url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}', z: 16, close: 0, credit: 'USGS' },
    center: [-73.95, 40.7], zoom: 9.9,
  },
  ch: {
    name: 'Switzerland', size: 'Medium', unit: 'km', start: 'Luzern', why: 'the closest big station to the country’s centre point',
    blurb: 'Four languages, 3,000 metres of altitude and connections that actually connect. Every fact about the terrain is a clue.',
    quirk: { id: 'view', name: 'Clear view', text: 'Radar questions asked from above 1,000 m cost one card less.' },
    hideAt: 7 * H, seekAt: 9 * H, deadline: 18 * H, change: 150, search: 10, perBit: 22, cards: [3, 6, 9, 12, 18], stuck: 20, reply: 12,
    radar: ask([5, 10, 25, 50, 75, 100], KM), thermo: 10 * KM, reach: [30, 60, 90, 120],
    match: ['adm:language', 'adm:canton', 'direct', 'poi:airport', 'poi:stadium'], measure: ['elev', 'temp', 'rain', 'lake', 'border', 'busy', 'name'],
    tentacle: [['museum', 8 * KM], ['castle', 10 * KM], ['zoo', 40 * KM]],
    photo: ['street', 'aerial', 'board'],
    aerial: { url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg', z: 16, close: 2, credit: 'swisstopo' },
    center: [8.2, 46.8], zoom: 7.1,
  },
  ie: {
    name: 'Ireland', size: 'Medium', unit: 'km', start: 'Athlone', why: 'the town at the geographic centre of the island',
    blurb: 'Few lines, long gaps. Miss the Westport train and you have two hours to think about it.',
    quirk: { id: 'chat', name: 'Window seat', text: 'Questions asked while you are riding a train cost one card less.' },
    hideAt: 7 * H, seekAt: 10 * H, deadline: 20.5 * H, change: 150, search: 10, perBit: 30, cards: [4, 8, 12, 16, 24], stuck: 20, reply: 15,
    radar: ask([5, 10, 25, 50, 100, 150], KM), thermo: 10 * KM, reach: [60, 120, 180],
    match: ['adm:province', 'adm:county', 'direct', 'poi:airport', 'poi:stadium'], measure: ['elev', 'temp', 'rain', 'coast', 'busy', 'name'],
    tentacle: [['museum', 25 * KM], ['castle', 25 * KM], ['university', 60 * KM]],
    photo: ['street', 'aerial', 'board'],
    aerial: { url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg', z: 14, credit: 'Sentinel-2 cloudless by EOX (contains modified Copernicus data 2020)' },
    center: [-7.6, 53.4], zoom: 6.3,
  },
  gb: {
    name: 'Great Britain', size: 'Large', unit: 'mi', start: 'Preston', why: 'the main-line station nearest the island’s centre of gravity',
    blurb: 'Over a thousand hiding places between Glasgow and London, on a railway that does not always keep its promises.',
    quirk: { id: 'leaves', name: 'Leaves on the line', text: 'One train in six runs 5 to 20 minutes late. Tight connections are a gamble.' },
    hideAt: 6 * H, seekAt: 10 * H, deadline: 23 * H, change: 240, search: 15, perBit: 34, cards: [5, 10, 15, 20, 30], stuck: 25, reply: 15,
    radar: ask([5, 10, 25, 50, 100, 200], MI), thermo: 25 * MI, reach: [60, 120, 180, 240],
    match: ['adm:nation', 'adm:county', 'direct', 'poi:airport', 'poi:theme_park', 'poi:zoo'], measure: ['elev', 'temp', 'rain', 'coast', 'busy', 'name'],
    tentacle: [['castle', 25 * MI], ['stadium', 25 * MI], ['zoo', 50 * MI]],
    photo: ['street', 'aerial', 'board'],
    aerial: { url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg', z: 14, credit: 'Sentinel-2 cloudless by EOX (contains modified Copernicus data 2020)' },
    center: [-3.2, 54.6], zoom: 5,
  },
}

/** Cards the hider draws per question, and how many they keep. */
export const COST = { radar: [2, 1], thermo: [2, 1], match: [3, 1], measure: [3, 1], reach: [3, 1], whatif: [3, 1], tentacle: [4, 2], photo: [1, 1], 'photo:board': [3, 1] }

export const CATS = {
  radar: ['Radar', 'Are you within a set distance of me?'],
  thermo: ['Thermometer', 'Am I closer than I was at an earlier stop?'],
  whatif: ['What if', 'If I went to that station, would I be closer to you?'],
  match: ['Matching', 'Do we have this in common?'],
  measure: ['Measuring', 'Do you have more or less of this than me?'],
  reach: ['Timetable', 'Could I be at your station within this time?'],
  tentacle: ['Tentacles', 'Which of the places around me is closest to you?'],
  photo: ['Evidence', 'Send me something. You work out what it means.'],
}

// The British timetable licence forbids redistribution, so that map only exists where its data was built.
if (globalThis.location && !['localhost', '127.0.0.1'].includes(location.hostname)) delete MAPS.gb
