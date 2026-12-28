"""Turns raw open data into one playable map.

usage: python build.py nyc|ch|ie|gb
Writes ../data/<map>.json (network, facts, territory) and ../data/<map>/<shard>.json (streets for the endgame).
OSM scans and API answers are cached in cache/, delete a file there to refresh it.
"""
import io, json, math, pickle, re, sys, time, urllib.request, zipfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import shapefile
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.spatial import cKDTree
from shapely.geometry import LineString, MultiPoint, Point, shape
from shapely.ops import unary_union

HERE = Path(__file__).parent
RAW, CACHE, OUT = HERE / "raw", HERE / "cache", HERE.parent / "data"
DATE = "20270120"  # an ordinary term-time Wednesday covered by every feed
SHARDS = 32
ZONE = 400  # metres, a quarter mile

MAPS = {
    "nyc": dict(
        feeds=["nyc_subway", "nyc_ferry", "nyc_siferry"], osm="nyc", geom="shapes", simplify=0.00025, cell=0.0004,
        airports=["JFK", "LGA", "EWR"], poi=["museum", "zoo", "stadium", "university", "hospital"],
        lines=[], weather=False,
    ),
    "ch": dict(
        feeds=["ch"], osm="ch", geom="osm", simplify=0.0009, cell=0.0015,
        airports=["ZRH", "GVA", "BSL", "BRN", "LUG", "ACH", "SIR"], poi=["museum", "zoo", "castle", "stadium", "theme_park"],
        lines=["border", "lake"], weather=True,
    ),
    "ie": dict(
        feeds=["ie_rail", "ie_luas"], osm="ie", geom="shapes", simplify=0.0009, cell=0.003,
        airports=["DUB", "ORK", "SNN", "NOC", "KIR", "CFN", "BFS", "BHD", "LDY"], poi=["museum", "zoo", "castle", "stadium", "university"],
        lines=["coast", "border"], weather=True,
    ),
    "gb": dict(
        feeds=["gb"], osm="gb", geom="osm", simplify=0.0015, cell=0.004,
        airports="LHR LGW STN LTN LCY SEN BHX MAN LPL LBA NCL EDI GLA PIK ABZ INV BRS CWL EXT SOU BOH NWI EMA HUY MME NQY DND".split(),
        poi=["museum", "zoo", "castle", "stadium", "theme_park"],
        lines=["coast"], weather=True,
    ),
}


def log(*a):
    print(f"[{time.strftime('%H:%M:%S')}]", *a, flush=True)


def cached(name, fn):
    f = CACHE / f"{name}.pkl"
    if f.exists():
        return pickle.loads(f.read_bytes())
    v = fn()
    CACHE.mkdir(exist_ok=True)
    f.write_bytes(pickle.dumps(v))
    return v


def project(lat0):
    """Local flat metres; good to well under 1% across any of these maps' neighbourhoods."""
    kx = 111320 * math.cos(math.radians(lat0))
    return lambda lon, lat: (np.asarray(lon) * kx, np.asarray(lat) * 110570)


def secs(s):
    p = s.str.split(":", expand=True).astype(int)
    return p[0] * 3600 + p[1] * 60 + p[2]


# ---------- timetable ----------

def read_feed(name):
    z = zipfile.ZipFile(RAW / f"{name}.zip")
    names = {Path(n).name: n for n in z.namelist()}
    rd = lambda f: pd.read_csv(z.open(names[f]), dtype=str, encoding="utf-8-sig", skipinitialspace=True) if f in names else None
    cal, ex = rd("calendar.txt"), rd("calendar_dates.txt")
    on = set()
    if cal is not None:
        day = pd.Timestamp(DATE).day_name().lower()
        on = set(cal[(cal[day] == "1") & (cal.start_date <= DATE) & (cal.end_date >= DATE)].service_id)
        if not on:  # expired feed: its weekly pattern is still right, only the validity window lapsed
            log(name, "calendar does not cover", DATE, "- using its latest weekday pattern")
            wk = cal[cal[day] == "1"]
            on = set(wk[wk.end_date == wk.end_date.max()].service_id)
    if ex is not None:
        d = ex[ex.date == DATE]
        on = (on | set(d[d.exception_type == "1"].service_id)) - set(d[d.exception_type == "2"].service_id)
    routes = rd("routes.txt")
    routes = routes[~routes.route_type.isin(["3", "714", "700"])]
    trips = rd("trips.txt")
    trips = trips[trips.service_id.isin(on) & trips.route_id.isin(routes.route_id)].merge(routes, on="route_id", suffixes=("", "_r"))
    st = []
    for ch in pd.read_csv(z.open(names["stop_times.txt"]), dtype=str, encoding="utf-8-sig", chunksize=2_000_000,
                          usecols=lambda c: c in {"trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "pickup_type", "drop_off_type"}):
        st.append(ch[ch.trip_id.isin(set(trips.trip_id))])
    st = pd.concat(st)
    st["departure_time"] = st.departure_time.fillna(st.arrival_time)
    st["arrival_time"] = st.arrival_time.fillna(st.departure_time)
    st = st.dropna(subset=["arrival_time"])
    st["arr"], st["dep"] = secs(st.arrival_time.str.strip()), secs(st.departure_time.str.strip())
    st["stop_sequence"] = st.stop_sequence.astype(int)
    st = st.sort_values(["trip_id", "stop_sequence"])
    log(name, len(trips), "trips on", DATE)
    return dict(name=name, stops=rd("stops.txt"), trips=trips, st=st, shapes=rd("shapes.txt"), transfers=rd("transfers.txt"))


def merge_stations(feeds, outline):
    """Platforms become stations; same-name neighbours and in-station transfers collapse into one."""
    rows, parent = [], {}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        parent[find(b)] = find(a)

    for fd in feeds:
        s = fd["stops"].copy()
        used = set(fd["st"].stop_id)
        for r in s.itertuples():
            k = (fd["name"], r.stop_id)
            par = getattr(r, "parent_station", None)
            parent.setdefault(k, k)
            if isinstance(par, str) and par:
                parent.setdefault((fd["name"], par), (fd["name"], par))
                union((fd["name"], par), k)
            rows.append((k, r.stop_name.strip(), float(r.stop_lat), float(r.stop_lon), r.stop_id in used))
        if fd["name"] == "nyc_subway":
            for r in fd["transfers"].itertuples():
                if r.from_stop_id != r.to_stop_id:
                    union((fd["name"], r.from_stop_id), (fd["name"], r.to_stop_id))
    df = pd.DataFrame(rows, columns=["k", "name", "lat", "lon", "used"])
    df = df[df.used].copy()
    by_name = defaultdict(list)
    for r in df.itertuples():
        for o in by_name[r.name]:
            if math.hypot((o.lat - r.lat) * 110570, (o.lon - r.lon) * 111320 * math.cos(math.radians(r.lat))) < 350:
                union(o.k, r.k)
        by_name[r.name].append(r)
    df["root"] = [find(k) for k in df.k]
    g = df.groupby("root")
    st = pd.DataFrame(dict(lat=g.lat.mean(), lon=g.lon.mean(), name=g.name.agg(lambda x: x.value_counts().index[0]))).reset_index()
    shapely.prepare(outline)
    st = st[shapely.contains_xy(outline, st.lon, st.lat)].reset_index(drop=True)
    idx = {r: i for i, r in enumerate(st.root)}
    return st, {k: idx[r] for k, r in zip(df.k, df.root) if r in idx}


def clean_name(m, n):
    if m == "gb":
        n = re.sub(r"\s+(Rail Station|Platform.*)$", "", n)
    if m == "ie":
        n = re.sub(r"^(MacDonagh|Colbert|Kent|Ceannt|Plunkett|Heuston|Connolly|Pearse) \(?", r"\1 ", n)
    return n.strip()


def build_trips(m, feeds, stop_of):
    routes, ridx, heads, hidx = [], {}, [], {}
    patterns, pidx, profiles, fidx, trips = [], {}, [], {}, []
    pair_shape = {}
    for fd in feeds:
        meta = fd["trips"].set_index("trip_id")
        cols = meta.columns
        fd["st"]["s"] = [stop_of.get((fd["name"], x), -1) for x in fd["st"].stop_id]
        info = {t: r for t, r in zip(meta.index, meta.to_dict("records"))}
        s = fd["st"]
        for tid, sub in zip(*groups(s)):
            stops, arr, dep = sub
            keep = [i for i in range(len(stops)) if stops[i] >= 0 and (i == 0 or stops[i] != stops[i - 1])]
            stops, arr, dep = [int(stops[i]) for i in keep], [int(arr[i]) for i in keep], [int(dep[i]) for i in keep]
            if len(stops) < 2:
                continue
            r = info[tid]
            short = str(r.get("route_short_name") if isinstance(r.get("route_short_name"), str) else "").strip()
            long = str(r.get("route_long_name") if isinstance(r.get("route_long_name"), str) else "").strip()
            label = {"gb": long, "ie": {"rail": "Intercity", "InterCity": "Intercity", "Green": "Luas Green", "Red": "Luas Red"}.get(short, short)}.get(m, short or long) or "Train"
            color = r.get("route_color") if isinstance(r.get("route_color"), str) and m == "nyc" else ""
            kind = int(r["route_type"])
            kind = 4 if kind in (4, 1000) else kind
            key = (label, color, kind)
            if key not in ridx:
                ridx[key] = len(routes)
                routes.append([label, color, kind])
            head = r.get("trip_headsign")
            head = clean_name(m, head) if isinstance(head, str) and head else None
            if head is None:
                head = "@%d" % stops[-1]
            if head not in hidx:
                hidx[head] = len(heads)
                heads.append(head)
            pk = tuple(stops)
            if pk not in pidx:
                pidx[pk] = len(patterns)
                patterns.append(stops)
            t0 = dep[0]
            prof = []
            for i in range(1, len(stops)):
                prof += [arr[i] - dep[i - 1], dep[i] - arr[i]]
            fk = tuple(prof)
            if fk not in fidx:
                fidx[fk] = len(profiles)
                profiles.append(prof)
            trips.append([pidx[pk], fidx[fk], t0, ridx[key], hidx[head]])
            if fd["shapes"] is not None and "shape_id" in cols and isinstance(r.get("shape_id"), str):
                for a, b in zip(stops, stops[1:]):
                    pair_shape.setdefault((a, b), (fd["name"], r["shape_id"]))
            pair_kind[(stops[0], stops[1])] = kind
            for a, b in zip(stops, stops[1:]):
                pair_kind[(a, b)] = kind
    trips.sort(key=lambda t: t[2])
    log(len(trips), "trips", len(patterns), "patterns", len(profiles), "profiles", len(routes), "routes")
    return routes, heads, patterns, profiles, trips, pair_shape


def groups(s):
    ids = s.trip_id.to_numpy()
    cut = np.flatnonzero(ids[1:] != ids[:-1]) + 1
    starts = np.r_[0, cut]
    S, A, D = (np.split(s[c].to_numpy(), cut) for c in ("s", "arr", "dep"))
    return ids[starts], zip(S, A, D)


pair_kind = {}

# ---------- OpenStreetMap ----------

WALK = {"residential", "tertiary", "secondary", "primary", "unclassified", "living_street", "pedestrian", "footway", "path",
        "steps", "service", "track", "tertiary_link", "secondary_link", "primary_link", "trunk"}
SKIP_SERVICE = {"parking_aisle", "driveway", "drive-through", "emergency_access"}
ZONE_POI = {
    "amenity": {"cafe", "pub", "bar", "restaurant", "fast_food", "bank", "pharmacy", "school", "library", "place_of_worship", "post_office",
                "theatre", "cinema", "hospital", "police", "fire_station", "townhall", "fountain", "university", "college", "community_centre"},
    "tourism": {"hotel", "museum", "artwork", "gallery", "viewpoint", "attraction", "hostel", "guest_house"},
    "shop": {"supermarket", "bakery", "convenience", "hairdresser", "clothes", "books", "bicycle", "florist"},
    "leisure": {"park", "playground", "pitch", "garden", "sports_centre"},
    "historic": {"memorial", "monument", "castle", "ruins"},
    "natural": {"peak"},
}
BIG = {("tourism", "museum"): "museum", ("tourism", "zoo"): "zoo", ("tourism", "theme_park"): "theme_park", ("leisure", "stadium"): "stadium",
       ("historic", "castle"): "castle", ("amenity", "university"): "university", ("amenity", "hospital"): "hospital"}


def scan_osm(name, lat, lon):
    """One streaming pass: notable places, rail track, and everything walkable near a station."""
    import osmium
    cell = 0.01
    near = set()
    for a, o in zip(lat, lon):
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                near.add((int(a // cell) + i, int(o // cell) + j))
    big, zone, streets, rail = [], [], [], []
    fp = osmium.FileProcessor(str(RAW / f"{name}.osm.pbf"), osmium.osm.NODE | osmium.osm.WAY).with_locations() \
        .with_filter(osmium.filter.KeyFilter("highway", "railway", "route", *ZONE_POI))
    for o in fp:
        t = o.tags
        if o.is_node():
            pts = [(o.location.lat, o.location.lon)]
        else:
            pts = [(n.location.lat, n.location.lon) for n in o.nodes if n.location.valid()]
            if len(pts) < 2:
                continue
            rw = t.get("railway")
            if rw in ("rail", "light_rail", "narrow_gauge", "subway", "tram", "funicular") and t.get("service") is None:
                rail.append([(n.ref, n.location.lat, n.location.lon) for n in o.nodes if n.location.valid()])
            hw = t.get("highway")
            if hw in WALK:
                if t.get("footway") in ("sidewalk", "crossing") or t.get("service") in SKIP_SERVICE or t.get("access") in ("private", "no") or t.get("foot") == "no":
                    continue
                if any((int(a // cell), int(b // cell)) in near for a, b in (pts[0], pts[len(pts) // 2], pts[-1])):
                    streets.append((t.get("name") or "", [(n.ref, n.location.lat, n.location.lon) for n in o.nodes if n.location.valid()]))
                continue
        nm = t.get("name")
        c = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
        for k, vals in ZONE_POI.items():
            v = t.get(k)
            if not v:
                continue
            if nm and (k, v) in BIG and ("wikidata" in t or "wikipedia" in t):
                big.append((BIG[(k, v)], nm, *c))
            if v in vals and (int(c[0] // cell), int(c[1] // cell)) in near:
                zone.append((v, nm or "", *c))
                break
        if nm and t.get("tourism") in ("zoo", "theme_park") and "wikidata" in t:
            big.append((t.get("tourism"), nm, *c))
        if nm and t.get("leisure") == "stadium" and "wikidata" in t:
            big.append(("stadium", nm, *c))
    log("osm", len(big), "big places", len(zone), "zone places", len(streets), "streets", len(rail), "rail ways")
    return big, zone, streets, rail


def segments_from_osm(pairs, lat, lon, rail, tol):
    ids, xy, ea, eb = {}, [], [], []
    for w in rail:
        prev = None
        for ref, a, o in w:
            if ref not in ids:
                ids[ref] = len(xy)
                xy.append((o, a))
            i = ids[ref]
            if prev is not None:
                ea.append(prev)
                eb.append(i)
            prev = i
    xy = np.array(xy)
    k = np.array([111320 * math.cos(math.radians(float(np.mean(lat)))), 110570])
    m = xy * k
    w = np.hypot(*(m[ea] - m[eb]).T) + 0.01
    n = len(xy)
    # stations hop between nearby parallel tracks so a path never dead-ends on the wrong platform
    tree = cKDTree(m)
    S = len(lat)
    sm = np.c_[lon, lat] * k
    sa, sb, sw = [], [], []
    for s in range(S):
        hit = tree.query_ball_point(sm[s], 250)
        if not hit:
            hit = [int(tree.query(sm[s])[1])]
        for h in hit:
            sa.append(n + s)
            sb.append(h)
            sw.append(np.hypot(*(m[h] - sm[s])) * 3 + 400)
    A = np.r_[ea, sa].astype(int)
    B = np.r_[eb, sb].astype(int)
    G = coo_matrix((np.r_[w, sw], (A, B)), shape=(n + S, n + S)).tocsr()
    allxy = np.vstack([xy, np.c_[lon, lat]])
    st_tree = cKDTree(sm)
    base, comp = {}, {}
    by_src = defaultdict(list)
    for a, b in pairs:
        by_src[a].append(b)
    done = 0
    for a, bs in by_src.items():
        far = max(math.hypot(*(sm[a] - sm[b])) for b in bs)
        dist, pred = dijkstra(G, directed=False, indices=n + a, return_predecessors=True, limit=far * 2.2 + 20000)
        for b in bs:
            if not np.isfinite(dist[n + b]) or dist[n + b] > math.hypot(*(sm[a] - sm[b])) * 3 + 15000:
                comp[(a, b)] = [a, b]
                base.setdefault((a, b), [[lon[a], lat[a]], [lon[b], lat[b]]])
                continue
            path, c = [], n + b
            while c >= 0:
                path.append(c)
                c = pred[c]
            path = path[::-1]
            P = allxy[path]
            # split at every station the track runs through, so express trains share geometry with stopping ones
            d, si = st_tree.query(P * k, distance_upper_bound=130)
            seq, cuts = [a], [0]
            i = 1
            while i < len(path) - 1:
                if np.isfinite(d[i]) and si[i] not in seq and si[i] != b:
                    j = i
                    best = i
                    while j < len(path) - 1 and np.isfinite(d[j]) and si[j] == si[i]:
                        if d[j] < d[best]:
                            best = j
                        j += 1
                    seq.append(int(si[i]))
                    cuts.append(best)
                    i = j
                else:
                    i += 1
            seq.append(b)
            cuts.append(len(path) - 1)
            comp[(a, b)] = seq
            for u, v, c0, c1 in zip(seq, seq[1:], cuts, cuts[1:]):
                if (u, v) not in base and (v, u) not in base:
                    g = [[lon[u], lat[u]]] + [list(p) for p in P[c0 + 1:c1]] + [[lon[v], lat[v]]]
                    base[(u, v)] = [list(p) for p in LineString(g).simplify(tol).coords]
        done += 1
        if done % 500 == 0:
            log("  rail paths", done, "/", len(by_src))
    return base, comp


def segments_from_shapes(pairs, pair_shape, feeds, lat, lon, tol):
    lines = {}
    for fd in feeds:
        if fd["shapes"] is None:
            continue
        sh = fd["shapes"]
        need = {s for f, s in pair_shape.values() if f == fd["name"]}
        sh = sh[sh.shape_id.isin(need)].copy()
        sh["q"] = sh.shape_pt_sequence.astype(int)
        for sid, g in sh.sort_values("q").groupby("shape_id"):
            c = np.c_[g.shape_pt_lon.astype(float), g.shape_pt_lat.astype(float)]
            if len(c) > 1:
                lines[(fd["name"], sid)] = LineString(c)
    base, comp = {}, {}
    for a, b in pairs:
        comp[(a, b)] = [a, b]
        if (a, b) in base or (b, a) in base:
            continue
        pa, pb = Point(lon[a], lat[a]), Point(lon[b], lat[b])
        ln = lines.get(pair_shape.get((a, b)))
        g = [[pa.x, pa.y], [pb.x, pb.y]]
        if ln is not None:
            x, y = ln.project(pa), ln.project(pb)
            cut = shapely.ops.substring(ln, x, y)
            if cut.geom_type == "LineString" and cut.length < pa.distance(pb) * 4 + 0.01:
                g = [g[0]] + [list(p) for p in cut.coords[1:-1]] + [g[1]]
        base[(a, b)] = [list(p) for p in LineString(g).simplify(tol).coords]
    return base, comp


def zones(lat, lon, streets, pois):
    """Walkable street graph within a quarter mile of each station, in metres from the platform."""
    cell = 0.005
    grid, pgrid = defaultdict(list), defaultdict(list)
    for w, (_, pts) in enumerate(streets):
        for key in {(int(a // cell), int(o // cell)) for _, a, o in pts}:
            grid[key].append(w)
    for i, p in enumerate(pois):
        pgrid[(int(p[2] // cell), int(p[3] // cell))].append(i)
    out = []
    for s in range(len(lat)):
        kx = 111320 * math.cos(math.radians(lat[s]))
        ci, cj = int(lat[s] // cell), int(lon[s] // cell)
        around = [(ci + i, cj + j) for i in (-1, 0, 1) for j in (-2, -1, 0, 1, 2)]
        ways = {w for k in around for w in grid.get(k, ())}
        nid, xy, deg, chains = {}, [], Counter(), []
        for w in ways:
            nm, pts = streets[w]
            run = []
            for ref, a, o in pts:
                x, y = (o - lon[s]) * kx, (a - lat[s]) * 110570
                if x * x + y * y <= (ZONE + 40) ** 2:
                    run.append((ref, x, y))
                else:
                    if len(run) > 1:
                        chains.append((nm, run))
                    run = []
            if len(run) > 1:
                chains.append((nm, run))
        for _, run in chains:
            for i, (ref, _, _) in enumerate(run):
                deg[ref] += 1 if i in (0, len(run) - 1) else 2
        names, nmi, edges = [""], {"": 0}, []
        ends = {r for _, run in chains for r in (run[0][0], run[-1][0])}
        for nm, run in chains:
            keep = [0] + [i for i in range(1, len(run) - 1) if deg[run[i][0]] > 2 or run[i][0] in ends] + [len(run) - 1]
            full = []
            for i, j in zip(keep, keep[1:]):
                ln = LineString([p[1:] for p in run[i:j + 1]]).simplify(6)
                pos = {p[1:]: p for p in run[i:j + 1]}
                full += [pos[c] for c in ln.coords[:-1]]
            full.append(run[-1])
            if nm not in nmi:
                nmi[nm] = len(names)
                names.append(nm)
            for p in full:
                if p[0] not in nid:
                    nid[p[0]] = len(xy)
                    xy.append((round(p[1]), round(p[2])))
            for p, q in zip(full, full[1:]):
                if nid[p[0]] != nid[q[0]]:
                    edges.append((nid[p[0]], nid[q[0]], nmi[nm]))
        if edges:
            e = np.array(edges)
            _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(len(xy), len(xy))), directed=False)
            main = np.bincount(lab).argmax()
            remap = {int(i): j for j, i in enumerate(np.flatnonzero(lab == main))}
            xy = [xy[i] for i in remap]
            edges = [(remap[a], remap[b], n) for a, b, n in edges if a in remap]
        if len(xy) < 8:  # no mapped paths here: a plain cross of tracks keeps the endgame playable
            xy = [(0, 0)] + [(round(r * math.cos(t)), round(r * math.sin(t))) for t in (0, 1.57, 3.14, 4.71) for r in (120, 240, 360)]
            edges = [(0 if r == 0 else 1 + 3 * d + r - 1, 1 + 3 * d + r, 0) for d in range(4) for r in range(3)]
        ps, seen = [], set()
        for k in around:
            for i in pgrid.get(k, ()):
                kd, nm, a, o = pois[i]
                x, y = round((o - lon[s]) * kx), round((a - lat[s]) * 110570)
                if x * x + y * y <= (ZONE + 40) ** 2 and (kd, nm, x // 20, y // 20) not in seen:
                    seen.add((kd, nm, x // 20, y // 20))
                    ps.append((x, y, kd, nm))
        out.append(dict(n=[c for p in xy for c in p], e=[c for p in edges for c in p], s=names, p=sorted(ps)))
    return out


# ---------- facts ----------

def elevation(lat, lon, z=11):
    from PIL import Image
    n, tiles, out = 2 ** z, {}, []
    xy = [((o + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(a))) / math.pi) / 2 * n) for a, o in zip(lat, lon)]
    path = lambda k: CACHE / "dem" / f"{z}-{k[0]}-{k[1]}.png"

    def fetch(k):
        if not path(k).exists():
            path(k).write_bytes(urllib.request.urlopen(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{k[0]}/{k[1]}.png", timeout=30).read())

    (CACHE / "dem").mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(16) as ex:
        list(ex.map(fetch, {(int(x), int(y)) for x, y in xy}))
    for x, y in xy:
        key = (int(x), int(y))
        if key not in tiles:
            tiles[key] = np.asarray(Image.open(path(key)).convert("RGB")).astype(int)
        r, g, b = tiles[key][int((y % 1) * 256), int((x % 1) * 256)]
        out.append(max(0, round(r * 256 + g + b / 256 - 32768)))
    return out


def weather(m, lat, lon, elev):
    """First two weeks of July from Open-Meteo's archive on a coarse grid, corrected for each station's altitude."""
    step = 0.25
    cells = sorted({(round(a / step) * step, round(o / step) * step) for a, o in zip(lat, lon)})

    def fetch():
        res = []
        for i in range(0, len(cells), 50):
            c = cells[i:i + 50]
            u = ("https://archive-api.open-meteo.com/v1/archive?latitude=" + ",".join(f"{x[0]:.2f}" for x in c) + "&longitude=" + ",".join(f"{x[1]:.2f}" for x in c)
                 + "&start_date=2026-07-01&end_date=2026-07-14&daily=temperature_2m_max,precipitation_sum&timezone=UTC")
            for attempt in range(5):
                try:
                    r = json.load(urllib.request.urlopen(u, timeout=60))
                    break
                except Exception as e:
                    log("weather retry", e)
                    time.sleep(20)
            r = r if isinstance(r, list) else [r]
            for q in r:
                T = [v for v in q["daily"]["temperature_2m_max"] if v is not None]
                R = [v for v in q["daily"]["precipitation_sum"] if v is not None]
                res.append((q["elevation"], sum(T) / len(T), sum(R)))
        return res

    W = cached(f"weather_{m}", fetch)
    C = np.array(cells)
    tree = cKDTree(C)
    d, i = tree.query(np.c_[lat, lon], k=min(4, len(cells)))
    w = 1 / (d + 0.03) ** 2
    w /= w.sum(1, keepdims=True)
    W = np.array(W)
    base = W[i, 1] + W[i, 0] * 0.0065
    T = (base * w).sum(1) - np.array(elev) * 0.0065
    R = (W[i, 2] * w).sum(1)
    return [round(float(x), 1) for x in T], [round(float(x)) for x in R]


def shp(name):
    z = zipfile.ZipFile(RAW / f"{name}.zip")
    b = next(n[:-4] for n in z.namelist() if n.endswith(".shp"))
    return shapefile.Reader(**{e: io.BytesIO(z.read(f"{b}.{e}")) for e in ("shp", "shx", "dbf")}, encoding="utf-8", encodingErrors="replace")


def line_distance(which, lat, lon, outline):
    k = np.array([111320 * math.cos(math.radians(float(np.mean(lat)))), 110570])
    box = shapely.box(*outline.bounds).buffer(0.8)
    if which == "coast":
        g = [shape(s.__geo_interface__) for s in shp("ne_coast").shapes()]
    elif which == "border":
        g = [shape(s.__geo_interface__) for s in shp("ne_borders").shapes()]
    else:
        g = [shape(s.__geo_interface__).boundary for f in ("ne_lakes", "ne_lakes_eu") for s in shp(f).shapes()]
    g = unary_union([x.intersection(box) for x in g if x.intersects(box)])
    g = shapely.transform(g, lambda p: p * k)
    pts = shapely.points(np.c_[lon, lat] * k)
    return [round(x) for x in shapely.distance(pts, g)]


FR = {"Genève", "Vaud", "Neuchâtel", "Jura"}


def language(canton, district):
    if canton in FR or district in {"La Broye", "La Glâne", "La Gruyère", "La Sarine", "La Veveyse", "Courtelary", "La Neuveville", "Moutier",
                                    "Conthey", "Entremont", "Hérens", "Martigny", "Monthey", "Saint-Maurice", "Sierre", "Sion"}:
        return "French"
    if canton == "Ticino" or district in {"Moësa", "Bernina"}:
        return "Italian"
    if district in {"Surselva", "Inn", "Albula"}:
        return "Romansh"
    return "German"


PROVINCE = {**dict.fromkeys("Clare Kerry Cork Limerick Tipperary Waterford".split(), "Munster"),
            **dict.fromkeys("Galway Mayo Sligo Leitrim Roscommon".split(), "Connacht"),
            **dict.fromkeys(["Donegal", "Cavan", "Monaghan", "Northern Ireland"], "Ulster")}


def areas(m):
    load = lambda f: [(x["properties"].get("shapeName", x["properties"].get("boroname", "")).strip(), shape(x["geometry"]).buffer(0)) for x in json.load(open(RAW / f"{f}.geojson"))["features"]]
    tidy = lambda n: re.sub(r"^(.*), (City|County) of$", r"\1", n)
    if m == "nyc":
        return load("nyc_adm1"), None
    if m == "ch":
        return load("ch_adm1"), load("ch_adm2")
    if m == "ie":
        ni = [a for a in load("gb_adm1") if a[0] == "Northern Ireland"]
        return load("ie_adm1") + ni, None
    nations = [a for a in load("gb_adm1") if a[0] != "Northern Ireland"]
    return nations, [(tidy(n), g) for n, g in load("gb_adm2")]


def locate(polys, lat, lon):
    tree = shapely.STRtree([g for _, g in polys])
    return [polys[i][0] for i in tree.nearest(shapely.points(lon, lat))]


def main(m):
    cfg = MAPS[m]
    t0 = time.time()
    a1, a2 = areas(m)
    outline = unary_union([g for _, g in a1])
    feeds = cached(f"feeds_{m}", lambda: [read_feed(f) for f in cfg["feeds"]])
    st, stop_of = merge_stations(feeds, outline.buffer(0.004))
    log(len(st), "stations")
    routes, heads, patterns, profiles, trips, pair_shape = build_trips(m, feeds, stop_of)

    # drop stations nothing calls at on the day
    live = sorted({s for p in patterns for s in p})
    re_ = {o: i for i, o in enumerate(live)}
    st = st.iloc[live].reset_index(drop=True)
    patterns = [[re_[s] for s in p] for p in patterns]
    pair_shape = {(re_[a], re_[b]): v for (a, b), v in pair_shape.items()}
    kinds = {(re_[a], re_[b]): v for (a, b), v in pair_kind.items()}
    lat, lon = st.lat.to_numpy(), st.lon.to_numpy()
    names = [clean_name(m, n) for n in st.name]
    dup = Counter(names)
    adm1 = locate(a1, lat, lon)
    adm2 = locate(a2, lat, lon) if a2 else None

    # identical names (23 St, five times over) get the lines that call there
    serves = defaultdict(Counter)
    for p, _, _, r, _ in trips:
        for s in patterns[p]:
            serves[s][r] += 1
    for i, n in enumerate(names):
        if dup[n] > 1:
            ls = sorted({routes[r][0] for r, c in serves[i].items() if c > 5}) if m == "nyc" else [(adm2 or adm1)[i]]
            names[i] = f"{n} ({'/'.join(ls)[:18]})" if ls else n
    heads = [names[re_[int(h[1:])]] if h.startswith("@") and int(h[1:]) in re_ else h for h in heads]

    big, zpoi, streets, rail = cached(f"osm_{m}", lambda: scan_osm(cfg["osm"], lat, lon))

    pairs = sorted({(a, b) for p in patterns for a, b in zip(p, p[1:])})
    if cfg["geom"] == "osm":
        base, comp = cached(f"rail_{m}", lambda: segments_from_osm(pairs, lat, lon, rail, cfg["simplify"]))
    else:
        base, comp = segments_from_shapes(pairs, pair_shape, feeds, lat, lon, cfg["simplify"])
    bkeys = list(base)
    bidx = {k: i for i, k in enumerate(bkeys)}
    enc = lambda g: [v for j, p in enumerate(g) for v in ((round(p[0] * 1e5) - (round(g[j - 1][0] * 1e5) if j else 0)), (round(p[1] * 1e5) - (round(g[j - 1][1] * 1e5) if j else 0)))]
    segs = [[a, b, *enc(base[(a, b)])] for a, b in bkeys]
    via = {}
    for (a, b), seq in comp.items():
        if len(seq) > 2:
            via[f"{a},{b}"] = seq[1:-1]
    log(len(pairs), "stop pairs ->", len(segs), "track pieces")

    # walking links between separate stations close enough to change at
    proj = project(float(lat.mean()))
    P = np.c_[proj(lon, lat)]
    foot = []
    for a, b in cKDTree(P).query_pairs(600 if m != "nyc" else 350):
        d = float(np.hypot(*(P[a] - P[b])))
        foot.append([a, b, round(d * 1.3 / 1.25) + 60])

    elev = elevation(lat, lon)
    facts = dict(elev=elev)
    if cfg["weather"]:
        facts["temp"], facts["rain"] = weather(m, lat, lon, elev)
    for w in cfg["lines"]:
        facts[w] = line_distance(w, lat, lon, outline)
    ap = pd.read_csv(RAW / "airports.csv")
    ap = ap[ap.iata_code.isin(cfg["airports"])]
    pois = {"airport": [[re.sub(r" (International )?Airport.*$", "", r.name_), round(r.latitude_deg, 5), round(r.longitude_deg, 5)] for r in ap.rename(columns={"name": "name_"}).itertuples()]}
    region = outline.buffer(0.02)
    shapely.prepare(region)
    for c in cfg["poi"]:
        seen, lst = {}, []
        for k, n, a, o in big:
            if k == c and shapely.contains_xy(region, o, a) and (n not in seen or abs(seen[n][0] - a) + abs(seen[n][1] - o) > 0.05):
                seen[n] = (a, o)
                lst.append([n, round(a, 5), round(o, 5)])
        pois[c] = lst
    log({k: len(v) for k, v in pois.items()})

    adm = {}
    if m == "nyc":
        adm["borough"] = adm1
    if m == "ch":
        adm["language"] = [language(c, d) for c, d in zip(adm1, adm2)]
        adm["canton"] = adm1
    if m == "ie":
        adm["province"] = [PROVINCE.get(c, "Leinster") for c in adm1]
        adm["county"] = adm1
    if m == "gb":
        adm["nation"] = adm1
        adm["county"] = adm2

    # territory: each station owns the land closest to it
    k = math.cos(math.radians(float(lat.mean())))
    vor = shapely.voronoi_polygons(MultiPoint(np.c_[lon * k, lat]), extend_to=shapely.box(*[v * (k if i % 2 == 0 else 1) for i, v in enumerate(outline.buffer(0.3).bounds)]))
    vt = shapely.STRtree(vor.geoms)
    own = vt.query(shapely.points(np.c_[lon * k, lat]), predicate="within")
    land = shapely.make_valid(outline.simplify(cfg["cell"]))
    cells = [None] * len(lat)
    for s, c in own.T:
        g = shapely.transform(vor.geoms[c], lambda p: p / [k, 1]).intersection(land)
        parts = [q for q in getattr(g, "geoms", [g]) if q.geom_type == "Polygon" and q.area > 1e-7]
        cells[s] = [[enc(list(r.coords)) for r in [q.exterior, *q.interiors]] for q in parts]
    parts = [q for q in getattr(land, "geoms", [land]) if q.geom_type == "Polygon" and q.area > (1e-5 if m == "nyc" else 1e-3)]

    data = dict(
        id=m, date=DATE, names=names, lat=[round(float(x), 5) for x in lat], lon=[round(float(x), 5) for x in lon],
        routes=routes, heads=heads, patterns=patterns, profiles=profiles,
        trips=[v for t in trips for v in t], segs=segs, via=via, segKind=[kinds.get(k, kinds.get(k[::-1], 2)) for k in bkeys],
        foot=foot, facts=facts, adm=adm, pois=pois, cells=cells, outline=[enc(list(q.exterior.coords)) for q in parts],
    )
    OUT.mkdir(exist_ok=True)
    js = json.dumps(data, ensure_ascii=False, separators=(",", ":"), default=lambda o: o.item())
    (OUT / f"{m}.json").write_text(js)
    zs = zones(lat, lon, streets, zpoi)
    (OUT / m).mkdir(exist_ok=True)
    for q in range(SHARDS):
        (OUT / m / f"{q}.json").write_text(json.dumps({i: zs[i] for i in range(q, len(zs), SHARDS)}, ensure_ascii=False, separators=(",", ":")))
    import gzip
    log(m, "done", len(names), "stations", f"{len(js) / 1e6:.1f} MB raw", f"{len(gzip.compress(js.encode())) / 1e6:.2f} MB gz",
        "streets", f"{sum((OUT / m / f'{q}.json').stat().st_size for q in range(SHARDS)) / 1e6:.1f} MB", f"{time.time() - t0:.0f}s")


if __name__ == "__main__":
    main(sys.argv[1])
