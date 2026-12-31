# /// script
# requires-python = ">=3.11"
# dependencies = ["DracoPy>=1.5", "pyproj>=3.6", "numpy>=2", "shapely>=2"]
# ///
"""uv run scripts/prepare_plateau_geo.py [cache directory]

Public data only. PLATEAU 2025 LOD1 buildings, Tokyo, processed by RE Info.
https://front.geospatial.jp/plateau_portal_site/
Use the municipal building ID, not the tile ID (different zooms overlap).
The Digital Agency publishes residential door points for Shinagawa; Minato
only uses individually reviewed residences. Never geocode a listing remotely.
"""
from collections import defaultdict
from pathlib import Path
import json
import re
import struct
import sys
import time
import urllib.request

import DracoPy
import numpy as np
import pyproj
import shapely

ROOT = Path(__file__).resolve().parents[1]
# Pin the model vintage to keep the building ID reviews reproducible.
SOURCES = {
    '13103': '71/15d8f0-c4e1-4866-8df4-e66cac71c248/13103_minato-ku_pref_2025_citygml_1_op_bldg_3dtiles_13103_minato-ku_lod1',
    '13109': '27/58e4c5-4b15-4b44-a819-a97fe8842c2d/13109_shinagawa-ku_pref_2025_citygml_1_op_bldg_3dtiles_13109_shinagawa-ku_lod1',
}
TO_GEO = pyproj.Transformer.from_crs(4978, 4979, always_xy=True)


def project(lat, lng):
    return shapely.Point((lng - 139.7) * 90500, (lat - 35.6) * 111000)


def center(polygon):
    p = polygon.centroid
    if not polygon.contains(p):
        p = polygon.representative_point()
    return [round((35.6 + p.y / 111000) * 1e6), round((139.7 + p.x / 90500) * 1e6)]


def tiles(cache, code):
    def fetch(name):
        if name != 'tileset.json' and not re.fullmatch(r'data/data[0-9]+\.b3dm', name):
            raise ValueError('Unexpected tile path')
        path = cache / (code + '-' + Path(name).name)
        if not path.exists():
            url = 'https://assets.cms.plateau.reearth.io/assets/' + SOURCES[code] + '/' + name
            with urllib.request.urlopen(url, timeout=60) as recv:
                data = recv.read()
            tmp = path.with_suffix('.part')
            tmp.write_bytes(data)
            tmp.replace(path)
            time.sleep(.35)
        return path.read_bytes()

    def walk(node):
        if 'content' in node:
            yield fetch(node['content']['uri'])
        for child in node.get('children', []):
            yield from walk(child)

    yield from walk(json.loads(fetch('tileset.json'))['root'])


def residences(data, code, reviewed):
    if data[:4] != b'b3dm':
        raise ValueError('Expected a B3DM tile')
    a, b, c, d = struct.unpack_from('<IIII', data, 12)
    batch = json.loads(data[28+a+b:28+a+b+c])
    selected = {}
    for idx, row in enumerate(batch['attributes']):
        if (row.get('bldg:storeysAboveGround') or 0) < 3 or '住宅' not in row.get('bldg:usage', ''):
            continue
        key = row['uro:BuildingIDAttribute'][0]['uro:buildingID']
        if row.get('bldg:address') and (reviewed is None or code == '13109' or key in reviewed):
            selected[idx] = key, row
    if not selected:
        return

    # Decode only the triangles belonging to the building's own batch.
    k = 28 + a + b + c + d
    size = struct.unpack_from('<I', data, k+12)[0]
    gltf = json.loads(data[k+20:k+20+size])
    primitive, = gltf['meshes'][0]['primitives']
    draco = primitive['extensions']['KHR_draco_mesh_compression']
    view = gltf['bufferViews'][draco['bufferView']]
    start = k + 28 + size + view.get('byteOffset', 0)
    mesh = DracoPy.decode(data[start:start+view['byteLength']])
    ids = mesh.get_attribute_by_unique_id(draco['attributes']['_BATCHID'])['data'].flatten()
    # glTF Y-up to earth-centred Z-up, then a local metric plane in Tokyo.
    xyz = mesh.points[:, [0, 2, 1]]
    xyz[:, 1] *= -1
    origin = np.array(gltf['extensions']['CESIUM_RTC']['center'])[:, None]
    lng, lat, _ = TO_GEO.transform(*(origin + xyz.T))
    xy = np.stack([(lng-139.7)*90500, (lat-35.6)*111000], axis=-1)
    faces = mesh.faces
    batches = ids[faces[:, 0]]
    for idx, (key, row) in selected.items():
        triangles = xy[faces[batches == idx]]
        if not len(triangles):
            continue
        surfaces = shapely.polygons(triangles)
        surfaces = surfaces[shapely.area(surfaces) > .2]
        if not len(surfaces):
            continue
        poly = shapely.union_all(surfaces, grid_size=.05).buffer(.08).buffer(-.08).simplify(.13)
        if poly.geom_type != 'Polygon' or poly.area < 55:
            continue
        district = row['bldg:address'].removeprefix('東京都')
        yield key, (district, row['bldg:storeysAboveGround'], row['bldg:usage'], poly)


def index(models, streets, reviewed):
    # A door across the road can be closer to a neighbour's building centre.
    # Use the actual outline and exclude competing buildings of the same height.
    keys = sorted(models)
    tree = shapely.STRtree([models[k][3] for k in keys])
    result = defaultdict(dict)
    for district, numbers in streets.items():
        for number, (lat, lng) in numbers.items():
            if '-' not in number:
                continue
            p = project(lat/1e6, lng/1e6)
            counts = defaultdict(list)
            for idx in tree.query(p, predicate='dwithin', distance=25):
                key = keys[idx]
                counts[models[key][1]].append(key)
            for floors, candidates in counts.items():
                if len(candidates) != 1:
                    continue
                key = candidates[0]
                area, _, usage, polygon = models[key]
                gap = p.distance(polygon)
                if area != district or usage != '共同住宅' or gap > 8:
                    continue
                # Low-rise blocks are dense. Some surveys count a basement
                # as a storey, so a nearer home one floor off is ambiguous.
                if floors < 6 and (gap > 5 or any(
                    p.distance(models[other][3]) <= gap
                    for level in (floors - 1, floors + 1) for other in counts.get(level, ())
                )):
                    continue
                y, x = center(polygon)
                if p.distance(project(y/1e6, x/1e6)) <= 35:
                    result[area][f'{number}/{floors}'] = [key, y, x]
    for key, row in reviewed.items():
        district, floors, usage, polygon = models[key]
        if district != row['district'] or floors != row['floors'] or usage != '共同住宅':
            raise ValueError('Review changed tower ' + key)
        slot = row['number'] + '/' + str(floors)
        if slot in result[district] and result[district][slot][0] != key:
            raise ValueError('Conflicting reviewed buildings at ' + district + slot)
        result[district][slot] = [key, *center(polygon)]
    return result


if __name__ == '__main__':
    cache = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT/'.local/plateau'
    cache.mkdir(exist_ok=True, parents=True)
    reviews = json.loads((ROOT/'data/reviewedAddresses.json').read_text())
    reviewed = {r['model']: r for r in reviews if 'model' in r}
    streets = json.loads((ROOT/'data/streetGeo.json').read_text())
    models = {}
    for code in SOURCES:
        for raw in tiles(cache, code):
            models.update(residences(raw, code, reviewed))
    output = index(models, streets, reviewed)
    print(len(models), 'models,', sum(map(len, output.values())), 'address/height candidates')
    if not output or not any(k.startswith('品川区') for k in output):
        raise SystemExit('Missing Shinagawa buildings')
    (ROOT/'data/plateauGeo.json').write_text(json.dumps(output, ensure_ascii=False, sort_keys=True,
                                                       separators=(',', ':')) + '\n')
