# Kerno Bridge for Fusion 360
#
# Serves the designs you have in Fusion to Kerno on 127.0.0.1, exports your local
# Fusion library, and walks a design's timeline so Kerno can replay it step by step.
#
# Install: copy this folder to
#   %APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns\FusionKernoBridge
# then restart Fusion, and start it from Scripts and Add-Ins -> Add-Ins -> Kerno Bridge -> Run.
#
# The first run writes token.txt next to this file. Localhost, LAN, and mycad.space
# connect automatically; any third-party page needs the token from token.txt.

import base64
import hashlib
import ipaddress
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
import uuid
from urllib.parse import parse_qs, unquote, urlparse

import adsk.core
import adsk.fusion

try:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
except Exception:  # pragma: no cover - Fusion ships a normal CPython
    BaseHTTPRequestHandler = object
    ThreadingHTTPServer = object

BRIDGE_NAME = 'Kerno Bridge'
BRIDGE_BUILD = '2026-12-16.03 loft-and-to-body-extrude'
PUMP_EVENT = 'KernoBridgePump'
DEFAULT_PORT = 8765
# The deployed app. A page from anywhere else needs the token as well.
ALLOWED_ORIGIN = 'https://mycad.space'

LIBRARY_FORMATS = {
    'step': {'filename': 'model.step', 'mime': 'application/step', 'label': 'STEP'},
    'f3d': {'filename': 'model.f3d', 'mime': 'application/octet-stream', 'label': 'F3D'},
    'stl': {'filename': 'model.stl', 'mime': 'model/stl', 'label': 'STL'},
    'iges': {'filename': 'model.igs', 'mime': 'model/iges', 'label': 'IGES'},
    'sat': {'filename': 'model.sat', 'mime': 'application/octet-stream', 'label': 'SAT'},
    'smt': {'filename': 'model.smt', 'mime': 'application/octet-stream', 'label': 'SMT'},
}

LIBRARY_ALLOWED_FILES = {
    'model.step': 'application/step',
    'model.f3d': 'application/octet-stream',
    'model.stl': 'model/stl',
    'model.igs': 'model/iges',
    'model.sat': 'application/octet-stream',
    'model.smt': 'application/octet-stream',
    'meta.json': 'application/json',
    'manifest.json': 'application/json',
    'dump.json': 'application/json',
    'thumb.png': 'image/png',
    'preview.gmesh': 'application/octet-stream',
}

_handlers = []


def _here():
    return os.path.dirname(os.path.abspath(__file__))


def _log_line(message):
    """A file beside the add-in. Fusion's Text Commands is easy to miss, and this survives."""
    try:
        with open(os.path.join(_here(), 'kerno-bridge.log'), 'a', encoding='utf-8') as handle:
            handle.write('%s  %s\n' % (time.strftime('%Y-%m-%d %H:%M:%S'), message))
    except Exception:
        pass


# --- millimetres -------------------------------------------------------------
# The Fusion API works in centimetres. Every number leaves this file in mm.
def mm(value):
    return round(float(value) * 10.0, 6)


def point_mm(point):
    return [mm(point.x), mm(point.y), mm(point.z)]


def vec_mm(vector, scale=1.0):
    return [round(float(vector.x) * scale, 6), round(float(vector.y) * scale, 6), round(float(vector.z) * scale, 6)]


def expression_of(value_input, fallback_cm=None):
    """A parameter's own text when it has one, else the number in mm."""
    if value_input is None:
        return None
    try:
        expression = value_input.expression
        if expression:
            return expression
    except Exception:
        pass
    try:
        if fallback_cm is not None:
            return '%g mm' % mm(fallback_cm)
    except Exception:
        pass
    return None


def parameter_expression(feature, wanted_names):
    """Fusion names a feature's numbers in its own model parameters."""
    try:
        params = feature.modelParameters
        count = params.count
    except Exception:
        return None
    candidates = []
    for index in range(count):
        try:
            param = params.item(index)
            candidates.append(param)
        except Exception:
            continue
    lowered = [name.lower() for name in wanted_names]
    for param in candidates:
        try:
            if param.name.lower() in lowered:
                return param.expression
        except Exception:
            continue
    for param in candidates:
        try:
            if any(word in param.name.lower() for word in lowered):
                return param.expression
        except Exception:
            continue
    return None


# --- sketch entities ---------------------------------------------------------
def _point2(point):
    return [mm(point.x), mm(point.y)]


def _is_type(entity, name):
    """cast() is the documented way to ask, but objectType never lies."""
    try:
        return str(getattr(entity, 'objectType', '')).endswith(name)
    except Exception:
        return False


def _cast(cls, entity, name):
    try:
        found = cls.cast(entity)
        if found:
            return found
    except Exception:
        pass
    return entity if _is_type(entity, name) else None


def _arc_points(arc):
    """Start, middle, and end of an arc, in sketch-space cm.

    Fusion curves have no evaluate(); you ask the curve's evaluator for a point at a
    parameter. This is the only path that knows which side of the chord the arc is on.
    """
    evaluator = arc.geometry.evaluator
    extents = evaluator.getParameterExtents()
    ok, start_param, end_param = extents[0], extents[1], extents[2]
    if not ok:
        raise RuntimeError('the arc has no parameter range')
    res_start = evaluator.getPointAtParameter(start_param)
    ok, start_point = res_start[0], res_start[1]
    if not ok:
        raise RuntimeError('the arc start would not evaluate')
    res_mid = evaluator.getPointAtParameter(start_param + (end_param - start_param) * 0.5)
    ok, mid_point = res_mid[0], res_mid[1]
    if not ok:
        raise RuntimeError('the arc middle would not evaluate')
    res_end = evaluator.getPointAtParameter(end_param)
    ok, end_point = res_end[0], res_end[1]
    if not ok:
        raise RuntimeError('the arc end would not evaluate')
    return start_point, mid_point, end_point


def _arc_from_centre(arc):
    """Last resort: centre, radius, and the two endpoints, taking the short way round."""
    import math

    centre = arc.centerSketchPoint.geometry
    radius = float(arc.radius)
    start = arc.startSketchPoint.geometry
    end = arc.endSketchPoint.geometry
    sx, sy = start.x - centre.x, start.y - centre.y
    ex, ey = end.x - centre.x, end.y - centre.y
    length = math.hypot(sx + ex, sy + ey)
    if length < 1e-9:
        # Half a circle: step off the chord to one side. The step is the radius
        # turned a quarter, so it must be normalised to one: unnormalised it
        # multiplies by the radius a second time and lands at R * R from the
        # centre, which is 3.5 mm wide of the arc on a 12.75 mm radius.
        span = math.hypot(sx, sy)
        if span < 1e-9:
            raise RuntimeError('the arc has no radius')
        mx, my = -sy / span, sx / span
    else:
        mx, my = (sx + ex) / length, (sy + ey) / length

    def point(px, py):
        return _point2(type('P', (), {'x': px, 'y': py})())

    return {
        'kind': 'arc',
        'start': _point2(start),
        'mid': point(centre.x + radius * mx, centre.y + radius * my),
        'end': _point2(end),
        'construction': bool(getattr(arc, 'isConstruction', False)),
    }


def entity_geometry(entity):
    """One sketch curve in sketch-space mm, or None for a curve Kerno cannot take yet."""
    line = _cast(adsk.fusion.SketchLine, entity, 'SketchLine')
    if line is not None:
        try:
            return {
                'kind': 'line',
                'start': _point2(line.startSketchPoint.geometry),
                'end': _point2(line.endSketchPoint.geometry),
                'construction': bool(line.isConstruction),
            }
        except Exception:
            return None

    circle = _cast(adsk.fusion.SketchCircle, entity, 'SketchCircle')
    if circle is not None:
        try:
            return {
                'kind': 'circle',
                'center': _point2(circle.centerSketchPoint.geometry),
                'radius': mm(circle.radius),
                'construction': bool(circle.isConstruction),
            }
        except Exception:
            return None

    arc = _cast(adsk.fusion.SketchArc, entity, 'SketchArc')
    if arc is not None:
        try:
            start, mid, end = _arc_points(arc)
            return {
                'kind': 'arc',
                'start': _point2(start),
                'mid': _point2(mid),
                'end': _point2(end),
                'construction': bool(arc.isConstruction),
            }
        except Exception:
            try:
                return _arc_from_centre(arc)
            except Exception:
                _log_line('an arc could not be read:\n' + traceback.format_exc())
                return None

    fitted = _cast(adsk.fusion.SketchFittedSpline, entity, 'SketchFittedSpline')
    if fitted is not None:
        try:
            pts = []
            fp = getattr(fitted, 'fitPoints', None)
            if fp is not None:
                for i in range(int(fp.count)):
                    pts.append(_point2(fp.item(i).geometry))
            if len(pts) < 2:
                pts = _sample_curve_2d(fitted, 24) or []
            if len(pts) >= 2:
                return {
                    'kind': 'spline',
                    'points': pts,
                    'closed': bool(getattr(fitted, 'isClosed', False)),
                    'construction': bool(fitted.isConstruction),
                }
        except Exception:
            _log_line('a fitted spline could not be read:\n' + traceback.format_exc())
            return None

    otype = str(getattr(entity, 'objectType', '') or '')
    if (
        'SketchControlPointSpline' in otype
        or 'SketchFixedSpline' in otype
        or 'SketchEllipse' in otype
        or 'SketchEllipticalArc' in otype
        or 'SketchConicCurve' in otype
    ):
        try:
            geom = getattr(entity, 'geometry', None)
            is_closed = bool(
                ('SketchEllipse' in otype and 'Arc' not in otype)
                or getattr(entity, 'isClosed', False)
                or getattr(geom, 'isClosed', False)
            )
            cp_count = 0
            try:
                cps = getattr(geom, 'controlPoints', None)
                if cps is not None:
                    cp_count = len(cps)
            except Exception:
                pass
            steps = max(24, min(64, cp_count)) if cp_count > 24 else 24
            pts = _sample_curve_2d(entity, steps) or []
            if is_closed and len(pts) >= 3 and _same_point(pts[0], pts[-1], 1e-3):
                pts = pts[:-1]
            if len(pts) >= 2:
                return {
                    'kind': 'spline',
                    'points': pts,
                    'closed': is_closed,
                    'construction': bool(getattr(entity, 'isConstruction', False)),
                }
        except Exception:
            _log_line('a spline could not be read:\n' + traceback.format_exc())
            return None
    return None


def _same_point(a, b, tolerance=1e-4):
    return abs(a[0] - b[0]) <= tolerance and abs(a[1] - b[1]) <= tolerance


def curve_index_for(geometry, curves):
    """Which exported curve is this one, by its own numbers. -1 when it is not there."""
    if not geometry:
        return -1
    for index, curve in enumerate(curves):
        if curve.get('kind') != geometry.get('kind'):
            continue
        if geometry['kind'] == 'circle':
            if _same_point(curve['center'], geometry['center']) and abs(curve['radius'] - geometry['radius']) <= 1e-4:
                return index
        elif geometry['kind'] == 'spline':
            pts_a = curve.get('points') or []
            pts_b = geometry.get('points') or []
            if len(pts_a) == len(pts_b) and len(pts_a) >= 2:
                mid_i = len(pts_a) // 2
                if (
                    _same_point(pts_a[0], pts_b[0])
                    and _same_point(pts_a[-1], pts_b[-1])
                    and _same_point(pts_a[mid_i], pts_b[mid_i])
                ):
                    return index
        elif _same_point(curve['start'], geometry['start']) and _same_point(curve['end'], geometry['end']):
            return index
    return -1


def _frame_of(sketch):
    try:
        transform = sketch.transform
        values = list(transform.asArray())
        if len(values) < 12:
            return None
        return {
            'origin': [mm(values[3]), mm(values[7]), mm(values[11])],
            'xAxis': [float(values[0]), float(values[4]), float(values[8])],
            'yAxis': [float(values[1]), float(values[5]), float(values[9])],
            'normal': [float(values[2]), float(values[6]), float(values[10])],
        }
    except Exception:
        return None


def _chain_uv_segments_to_rings(segments, tol=0.025):
    """Chain 2D UV polyline segments head-to-tail into closed open-ring loops (mm)."""
    if not segments:
        return []
    used = [False] * len(segments)
    rings = []
    def _d2(a, b):
        dx = a[0] - b[0]
        dy = a[1] - b[1]
        return (dx * dx + dy * dy) ** 0.5
    for start_idx in range(len(segments)):
        if used[start_idx]:
            continue
        used[start_idx] = True
        ring = list(segments[start_idx])
        if len(ring) < 2:
            continue
        # If this single segment is already closed (e.g. full circle / closed spline)
        if len(ring) >= 4 and _d2(ring[0], ring[-1]) <= tol:
            ring = ring[:-1]
            rings.append(ring)
            continue
        for _ in range(len(segments)):
            if _d2(ring[0], ring[-1]) <= tol and len(ring) >= 4:
                break
            cur = ring[-1]
            best_i = -1
            best_rev = False
            best_d = tol
            for j in range(len(segments)):
                if used[j]:
                    continue
                seg = segments[j]
                if len(seg) < 2:
                    continue
                ds = _d2(cur, seg[0])
                if ds <= best_d:
                    best_d = ds
                    best_i = j
                    best_rev = False
                de = _d2(cur, seg[-1])
                if de <= best_d:
                    best_d = de
                    best_i = j
                    best_rev = True
            if best_i < 0:
                break
            used[best_i] = True
            nxt = list(reversed(segments[best_i])) if best_rev else list(segments[best_i])
            ring.extend(nxt[1:])
        if len(ring) >= 3 and _d2(ring[0], ring[-1]) <= tol * 2.0:
            if _d2(ring[0], ring[-1]) <= tol:
                ring = ring[:-1]
            # Deduplicate consecutive near-identical points
            clean = []
            for pt in ring:
                if not clean or _d2(clean[-1], pt) > 1e-4:
                    clean.append([round(pt[0], 5), round(pt[1], 5)])
            if len(clean) >= 3 and _d2(clean[0], clean[-1]) <= 1e-4:
                clean.pop()
            if len(clean) >= 3:
                rings.append(clean)
    return rings


def serialize_sketch_texts(sketch):
    """Export SketchText entities as exact 2D UV glyph contours via SketchText.asCurves()."""
    texts = []
    try:
        st_col = getattr(sketch, 'sketchTexts', None)
        if st_col is None or int(st_col.count) == 0:
            return texts
    except Exception:
        return texts
    for ti in range(int(st_col.count)):
        try:
            st = st_col.item(ti)
            content = ''
            try:
                content = str(st.text or '')
            except Exception:
                content = ''
            font_family = 'Inter'
            try:
                if st.fontName:
                    font_family = str(st.fontName)
            except Exception:
                pass
            size_mm = 5.0
            try:
                h = mm(st.height)
                if h > 0.05:
                    size_mm = round(h, 4)
            except Exception:
                pass
            raw_curves = None
            try:
                raw_curves = st.asCurves()
            except Exception:
                raw_curves = None
            if raw_curves is None:
                continue
            curve_items = []
            if hasattr(raw_curves, 'count') and hasattr(raw_curves, 'item'):
                for ci in range(int(raw_curves.count)):
                    curve_items.append(raw_curves.item(ci))
            else:
                try:
                    curve_items = list(raw_curves)
                except Exception:
                    curve_items = []
            if not curve_items:
                continue
            segs = []
            for c in curve_items:
                try:
                    # Handle both 3D and 2D curves returned by SketchText.asCurves()
                    line = adsk.core.Line3D.cast(c) or adsk.core.Line2D.cast(c)
                    if line is not None:
                        segs.append([_point2(line.startPoint), _point2(line.endPoint)])
                        continue
                    ev = c.evaluator
                    ok, sp, ep = ev.getParameterExtents()
                    if not ok:
                        continue
                    steps = 8
                    if adsk.core.Circle3D.cast(c) is not None or adsk.core.Circle2D.cast(c) is not None:
                        steps = 20
                    pts = []
                    for si in range(steps + 1):
                        t = sp + (ep - sp) * (si / float(steps))
                        ok_p, p = ev.getPointAtParameter(t)
                        if ok_p:
                            pts.append(_point2(p))
                    if len(pts) >= 2:
                        segs.append(pts)
                except Exception:
                    continue
            contours = _chain_uv_segments_to_rings(segs)
            if not contours:
                continue
            min_u = min(pt[0] for ring in contours for pt in ring)
            max_u = max(pt[0] for ring in contours for pt in ring)
            min_v = min(pt[1] for ring in contours for pt in ring)
            max_v = max(pt[1] for ring in contours for pt in ring)
            texts.append({
                'index': ti,
                'content': content or 'Text',
                'fontFamily': font_family,
                'sizeMm': size_mm,
                'origin': [round(min_u, 5), round(min_v, 5)],
                'contours': contours,
                'bbox': {
                    'min': [round(min_u, 5), round(min_v, 5)],
                    'max': [round(max_u, 5), round(max_v, 5)],
                },
            })
        except Exception as err:
            _log_line('serialize_sketch_texts failed on %s[%d]: %s' % (getattr(sketch, 'name', '?'), ti, err))
    return texts


def serialize_sketch(sketch):
    """Every curve in the sketch, plus what could not be read.

    A dropped curve used to vanish without a word, which is how a rounded rectangle
    arrived with gaps at the corners. The caller turns a non-empty `dropped` into a
    reason so the step is reported instead of half-built.
    """
    curves = []
    found = {'lines': 0, 'arcs': 0, 'circles': 0, 'splines': 0}
    dropped = []
    try:
        collection = sketch.sketchCurves
    except Exception:
        return curves, found, ['the curve collection']

    for attribute, key, singular in (
        ('sketchLines', 'lines', 'line'),
        ('sketchArcs', 'arcs', 'arc'),
        ('sketchCircles', 'circles', 'circle'),
        ('sketchFittedSplines', 'splines', 'spline'),
        ('sketchControlPointSplines', 'splines', 'spline'),
        ('sketchFixedSplines', 'splines', 'spline'),
        ('sketchEllipses', 'splines', 'spline'),
        ('sketchEllipticalArcs', 'splines', 'spline'),
        ('sketchConicCurves', 'splines', 'spline'),
    ):
        try:
            items = getattr(collection, attribute)
            count = items.count
        except Exception:
            dropped.append('%s (could not list)' % key)
            continue
        for index in range(count):
            try:
                entity = items.item(index)
            except Exception:
                continue
            found[key] += 1
            geometry = entity_geometry(entity)
            if geometry is None:
                dropped.append(singular)
            else:
                curves.append(geometry)

    # Approximate SketchEllipses as 8 smooth 3-point arcs so closed elliptical profiles
    # (e.g. relief grooves) can be extruded or swept in Kerno without a dedicated ellipse primitive.
    try:
        ellipses = getattr(collection, 'sketchEllipses', None)
        if ellipses is not None and int(ellipses.count) > 0:
            import math
            found['ellipses'] = int(ellipses.count)
            for ei in range(int(ellipses.count)):
                try:
                    el = ellipses.item(ei)
                    c = el.centerSketchPoint.geometry
                    cx, cy = mm(c.x), mm(c.y)
                    maj = el.majorAxis
                    r_maj = mm(el.majorAxisRadius)
                    r_min = mm(el.minorAxisRadius)
                    ang = math.atan2(float(maj.y), float(maj.x))
                    ca, sa = math.cos(ang), math.sin(ang)
                    is_cons = bool(el.isConstruction)
                    def _e_pt(theta):
                        lx = r_maj * math.cos(theta)
                        ly = r_min * math.sin(theta)
                        return [round(cx + lx * ca - ly * sa, 6), round(cy + lx * sa + ly * ca, 6)]
                    segs = 2
                    for si in range(segs):
                        t0 = (2.0 * math.pi * si) / segs
                        tm = (2.0 * math.pi * (si + 0.5)) / segs
                        t1 = (2.0 * math.pi * (si + 1)) / segs
                        curves.append({
                            'kind': 'arc',
                            'start': _e_pt(t0),
                            'mid': _e_pt(tm),
                            'end': _e_pt(t1),
                            'construction': is_cons,
                        })
                except Exception:
                    dropped.append('ellipse')
    except Exception:
        pass
    return curves, found, dropped


def serialize_sketch_constraints_and_dimensions(sketch):
    """Export geometric constraints (plus shared-vertex coincidences & fixed points) and
    sketch dimensions (with parameter expressions) indexed to serialize_sketch()'s curveIndex."""
    constraints = []
    dimensions = []
    try:
        collection = sketch.sketchCurves
    except Exception:
        return constraints, dimensions

    # Build the exact same curveIndex mapping as serialize_sketch().
    curve_by_token = {}
    point_owners = {}  # point entityToken -> list of {'curveIndex': idx, 'role': 'p1'|'p2'|'c'}
    point_coords = {}  # point entityToken -> [u, v]
    fixed_points = set()
    fixed_curves = set()
    origin_token = None
    try:
        op = getattr(sketch, 'originPoint', None)
        if op is not None:
            origin_token = str(getattr(op, 'entityToken', '') or '') or None
    except Exception:
        pass

    def _record_point(pt, curve_idx, role):
        if pt is None:
            return
        try:
            tok = str(getattr(pt, 'entityToken', '') or '')
        except Exception:
            tok = ''
        if not tok:
            return
        point_owners.setdefault(tok, []).append({'curveIndex': curve_idx, 'role': role})
        if tok not in point_coords:
            try:
                g = pt.geometry
                point_coords[tok] = [round(mm(g.x), 6), round(mm(g.y), 6)]
            except Exception:
                pass
        try:
            if bool(getattr(pt, 'isFixed', False)):
                fixed_points.add(tok)
        except Exception:
            pass

    curve_idx = 0
    for attribute in ('sketchLines', 'sketchArcs', 'sketchCircles'):
        try:
            items = getattr(collection, attribute)
            count = int(items.count)
        except Exception:
            continue
        for i in range(count):
            try:
                entity = items.item(i)
            except Exception:
                continue
            if entity_geometry(entity) is None:
                continue
            try:
                tok = str(getattr(entity, 'entityToken', '') or '')
            except Exception:
                tok = ''
            if tok:
                curve_by_token[tok] = curve_idx
            try:
                if bool(getattr(entity, 'isFixed', False)):
                    fixed_curves.add(curve_idx)
            except Exception:
                pass
            if attribute == 'sketchLines':
                _record_point(getattr(entity, 'startSketchPoint', None), curve_idx, 'p1')
                _record_point(getattr(entity, 'endSketchPoint', None), curve_idx, 'p2')
            elif attribute == 'sketchArcs':
                _record_point(getattr(entity, 'startSketchPoint', None), curve_idx, 'p1')
                _record_point(getattr(entity, 'endSketchPoint', None), curve_idx, 'p2')
                _record_point(getattr(entity, 'centerSketchPoint', None), curve_idx, 'c')
            elif attribute == 'sketchCircles':
                _record_point(getattr(entity, 'centerSketchPoint', None), curve_idx, 'c')
            curve_idx += 1

    def _ref_entity(ent):
        if ent is None:
            return None
        try:
            tok = str(getattr(ent, 'entityToken', '') or '')
        except Exception:
            tok = ''
        if tok and tok in curve_by_token:
            return {'curveIndex': curve_by_token[tok]}
        otype = str(getattr(ent, 'objectType', '')).rsplit('::', 1)[-1]
        if 'SketchPoint' in otype:
            rec = {'kind': 'point'}
            if tok and tok == origin_token:
                rec['isOrigin'] = True
            if tok and tok in point_owners:
                rec['owners'] = point_owners[tok]
            if tok and tok in point_coords:
                rec['coords'] = point_coords[tok]
            else:
                try:
                    g = ent.geometry
                    rec['coords'] = [round(mm(g.x), 6), round(mm(g.y), 6)]
                except Exception:
                    pass
            return rec
        return None

    # 1. Shared-vertex coincidences: Fusion welds endpoints via shared SketchPoint objects.
    for tok, owners in point_owners.items():
        if tok == origin_token and len(owners) >= 1:
            for ow in owners:
                constraints.append({
                    'kind': 'CoincidentConstraint',
                    'refs': {
                        'entity': {'kind': 'point', 'isOrigin': True, 'coords': [0, 0]},
                        'point': {'kind': 'point', 'owners': [ow], 'coords': point_coords.get(tok, [0, 0])},
                    },
                })
        if len(owners) >= 2:
            anchor = owners[0]
            coords = point_coords.get(tok)
            for other in owners[1:]:
                constraints.append({
                    'kind': 'CoincidentConstraint',
                    'refs': {
                        'entity': {'kind': 'point', 'owners': [anchor], **({'coords': coords} if coords else {})},
                        'point': {'kind': 'point', 'owners': [other], **({'coords': coords} if coords else {})},
                    },
                })

    # 2. Fixed points & curves (excluding origin).
    for tok in fixed_points:
        if tok == origin_token:
            continue
        owners = point_owners.get(tok)
        if owners:
            constraints.append({
                'kind': 'FixConstraint',
                'refs': {'entity': {'kind': 'point', 'owners': [owners[0]], **({'coords': point_coords[tok]} if tok in point_coords else {})}},
            })
    for ci in sorted(fixed_curves):
        constraints.append({
            'kind': 'FixConstraint',
            'refs': {'entity': {'curveIndex': ci}},
        })

    # 3. Explicit geometricConstraints from Fusion.
    try:
        cons = getattr(sketch, 'geometricConstraints', None)
        if cons is not None:
            for i in range(int(cons.count)):
                try:
                    c = cons.item(i)
                    kind = str(getattr(c, 'objectType', '')).rsplit('::', 1)[-1]
                    refs = {}
                    for attr in (
                        'entity', 'entityOne', 'entityTwo', 'line', 'lineOne', 'lineTwo',
                        'point', 'pointOne', 'pointTwo', 'symmetryLine', 'curveOne', 'curveTwo',
                        'midPointCurve',
                    ):
                        val = getattr(c, attr, None)
                        if val is not None:
                            r = _ref_entity(val)
                            if r is not None:
                                refs[attr] = r
                    if kind in ('OffsetConstraint', 'Offset2Constraint'):
                        try:
                            def _iter_curves(col):
                                if col is None:
                                    return []
                                if isinstance(col, (list, tuple)):
                                    return list(col)
                                cnt = getattr(col, 'count', None)
                                itm = getattr(col, 'item', None)
                                if cnt is not None and not callable(cnt) and callable(itm):
                                    return [itm(k) for k in range(int(cnt))]
                                try:
                                    return list(col)
                                except Exception:
                                    return []
                            parents = []
                            children = []
                            pc = getattr(c, 'parentCurves', None)
                            cc = getattr(c, 'childCurves', None)
                            for item in _iter_curves(pc):
                                r = _ref_entity(item)
                                if r is not None and 'curveIndex' in r:
                                    parents.append(r['curveIndex'])
                            for item in _iter_curves(cc):
                                r = _ref_entity(item)
                                if r is not None and 'curveIndex' in r:
                                    children.append(r['curveIndex'])
                            if parents and children:
                                dim_obj = getattr(c, 'dimension', None)
                                expr = ''
                                val_mm = 0.0
                                if dim_obj is not None:
                                    dp = getattr(dim_obj, 'parameter', None)
                                    if dp is not None:
                                        expr = str(getattr(dp, 'expression', '') or '').strip()
                                        try:
                                            val_mm = round(mm(float(dp.value)), 6)
                                        except Exception:
                                            val_mm = 0.0
                                constraints.append({
                                    'kind': 'OffsetConstraint',
                                    'refs': {},
                                    'parentCurves': parents,
                                    'childCurves': children,
                                    'expression': expr,
                                    'valueMm': val_mm,
                                })
                        except Exception:
                            pass
                        continue
                    if refs:
                        constraints.append({'kind': kind, 'refs': refs})
                except Exception:
                    continue
    except Exception:
        pass

    # 4. SketchDimensions with parameter expressions.
    orient_names = {0: 'aligned', 1: 'horizontal', 2: 'vertical'}
    try:
        dims = getattr(sketch, 'sketchDimensions', None)
        if dims is not None:
            for i in range(int(dims.count)):
                try:
                    d = dims.item(i)
                    kind = str(getattr(d, 'objectType', '')).rsplit('::', 1)[-1]
                    p = getattr(d, 'parameter', None)
                    if p is None:
                        continue
                    expr = str(getattr(p, 'expression', '') or '').strip()
                    if not expr:
                        continue
                    unit = str(getattr(p, 'unit', '') or '')
                    try:
                        raw_val = float(p.value)
                    except Exception:
                        raw_val = 0.0
                    is_angle = ('Angular' in kind) or (unit.lower() in ('deg', 'rad'))
                    value_mm = round(raw_val * 180.0 / 3.141592653589793, 6) if is_angle else round(mm(raw_val), 6)
                    rec = {
                        'kind': kind,
                        'isDriving': bool(getattr(d, 'isDriving', True)),
                        'expression': expr,
                        'valueMm': value_mm,
                    }
                    if kind == 'SketchLinearDimension':
                        try:
                            ori = int(getattr(d, 'orientation', 0))
                            rec['orientation'] = orient_names.get(ori, 'aligned')
                        except Exception:
                            pass
                    try:
                        tp = getattr(d, 'textPosition', None)
                        if tp is not None:
                            rec['textPosition'] = [round(mm(tp.x), 6), round(mm(tp.y), 6)]
                    except Exception:
                        pass
                    refs = {}
                    for attr in ('entity', 'entityOne', 'entityTwo', 'line', 'lineOne', 'lineTwo', 'point', 'pointOne', 'pointTwo'):
                        val = getattr(d, attr, None)
                        if val is not None:
                            r = _ref_entity(val)
                            if r is not None:
                                refs[attr] = r
                    if refs:
                        rec['refs'] = refs
                        dimensions.append(rec)
                except Exception:
                    continue
    except Exception:
        pass

    return constraints, dimensions


# --- features ----------------------------------------------------------------
FEATURE_NAMES = {
    'ExtrudeFeature': 'extrude',
    'FilletFeature': 'fillet',
    'ChamferFeature': 'chamfer',
    'RevolveFeature': 'revolve',
    'SweepFeature': 'sweep',
    'LoftFeature': 'loft',
    'ShellFeature': 'shell',
    'HoleFeature': 'hole',
    'RectangularPatternFeature': 'patternRect',
    'CircularPatternFeature': 'patternCirc',
    'MirrorFeature': 'mirror',
    'CombineFeature': 'combine',
    'SplitBodyFeature': 'splitBody',
    'MoveFeature': 'move',
    'ScaleFeature': 'scale',
    'DraftFeature': 'draft',
    'RibFeature': 'rib',
    'WebFeature': 'web',
    'ThreadFeature': 'thread',
    'EmbossFeature': 'emboss',
    'PatchFeature': 'patch',
    'StitchFeature': 'stitch',
    'BoundaryFillFeature': 'boundaryFill',
    'BoxFeature': 'box',
    'CylinderFeature': 'cylinder',
    'SphereFeature': 'sphere',
}


def short_type(feature):
    raw = ''
    try:
        raw = feature.objectType or ''
    except Exception:
        pass
    short = raw.split('::')[-1]
    return FEATURE_NAMES.get(short, short.replace('Feature', '').lower() or 'feature')


def feature_id(feature, index):
    try:
        timeline = feature.timelineObject
        if timeline:
            return 'tl-%d' % timeline.index
    except Exception:
        pass
    try:
        token = feature.entityToken
        if token:
            return 'tok-%s' % token[-12:]
    except Exception:
        pass
    return 'step-%d' % index


def unsupported(feature, index, reason=None):
    kind = short_type(feature)
    return {
        'kind': 'feature',
        'type': kind,
        'id': feature_id(feature, index),
        'name': feature.name or kind,
        'reason': reason
        or ('%s has no Kerno equivalent yet. The importer rebuilds sketches, extrudes, fillets, chamfers, moves, body copies, and body removes.'
            % kind),
    }


def profile_curves(profile, curves):
    """The sketch curve indexes that bound this profile."""
    indexes = []
    try:
        loops = profile.profileLoops
        loop_count = loops.count
    except Exception:
        return None
    for loop_index in range(loop_count):
        try:
            loop = loops.item(loop_index)
            loop_curves = loop.profileCurves
            count = loop_curves.count
        except Exception:
            return None
        for curve_index in range(count):
            try:
                entity = loop_curves.item(curve_index).sketchEntity
            except Exception:
                return None
            index = curve_index_for(entity_geometry(entity), curves)
            if index < 0:
                return None
            if index not in indexes:
                indexes.append(index)
    if not indexes:
        return None
    return sorted(indexes)


def _profile_sketch_names(profile):
    """Every sketch that owns a curve of this profile.

    feature.profile.parentSketch is empty on some extrudes (and on anything built in a
    component). Each profile curve still knows its own entity, and that entity knows
    its sketch, so this works where the profile's own property does not.
    """
    names = []
    try:
        loops = profile.profileLoops
        loop_count = loops.count
    except Exception:
        return names
    for loop_index in range(loop_count):
        try:
            curves = loops.item(loop_index).profileCurves
            count = curves.count
        except Exception:
            continue
        for curve_index in range(count):
            try:
                entity = curves.item(curve_index).sketchEntity
                name = entity.parentSketch.name
            except Exception:
                continue
            if name and name not in names:
                names.append(name)
    return names


def _unwrap_profiles(source):
    """The Profile objects inside whatever an extrude calls its profile."""
    if source is None:
        return []
    if hasattr(source, 'profileLoops'):
        return [source]
    found = []
    try:
        count = source.count
        for index in range(count):
            item = source.item(index)
            if hasattr(item, 'profileLoops'):
                found.append(item)
    except Exception:
        pass
    return found


def _profile_report(profile, curves_for_sketch):
    """What this profile actually is, for the reason on a step that could not be read."""
    parts = ['profile=%s' % str(getattr(profile, 'objectType', '?')).split('::')[-1]]
    profiles = _unwrap_profiles(profile)
    parts.append('profiles=%d' % len(profiles))
    if not profiles:
        parts.append('(a collection of profiles is not wrapped in a Profile)')
        return ' '.join(parts)

    names = []
    kinds = {}
    total = 0
    for item in profiles[:200]:
        try:
            loops = item.profileLoops
            loop_count = loops.count
        except Exception as error:
            parts.append('unreadable=%s' % error)
            continue
        for loop_index in range(min(loop_count, 200)):
            try:
                curves = loops.item(loop_index).profileCurves
            except Exception:
                continue
            for curve_index in range(min(curves.count, 200)):
                try:
                    entity = curves.item(curve_index).sketchEntity
                except Exception:
                    continue
                total += 1
                kind = str(getattr(entity, 'objectType', '?')).split('::')[-1]
                kinds[kind] = kinds.get(kind, 0) + 1
                try:
                    name = entity.parentSketch.name
                    if name and name not in names:
                        names.append(name)
                except Exception:
                    if '<no sketch>' not in names:
                        names.append('<no sketch>')

    parts.append('curves=%d' % total)
    if kinds:
        parts.append('of=' + ','.join('%s x%d' % (kind, count) for kind, count in sorted(kinds.items())))
    parts.append('sketches=' + (','.join(names) if names else 'none'))
    parts.append('known=' + ('yes' if any(name in curves_for_sketch for name in names) else 'no'))
    return ' '.join(parts)


def _profiles_of(feature):
    """The profiles an extrude was built from.

    A single region gives a Profile. Several regions selected together give an
    ObjectCollection, which has no profileLoops of its own: that is why a multi-region
    extrude looked like it had no profile at all.
    """
    try:
        source = feature.profile
    except Exception:
        return []
    found = _unwrap_profiles(source)
    if found:
        return found
    try:
        inner = source.profiles
        for index in range(inner.count):
            item = inner.item(index)
            if hasattr(item, 'profileLoops'):
                found.append(item)
    except Exception:
        pass
    return found


def _face_profiles_of(feature):
    """Collect any BRepFace items selected directly as extrude profiles."""
    found = []
    try:
        source = feature.profile
    except Exception:
        return found
    if source is None:
        return found
    try:
        single = adsk.fusion.BRepFace.cast(source)
        if single is not None:
            return [single]
    except Exception:
        pass
    if hasattr(source, 'count') and hasattr(source, 'item'):
        try:
            for idx in range(int(source.count)):
                item = source.item(idx)
                bf = adsk.fusion.BRepFace.cast(item)
                if bf is not None:
                    found.append(bf)
        except Exception:
            pass
    return found


def serialize_extrude(feature, index, curves_for_sketch):
    profile_objects = _profiles_of(feature)
    face_profile_objects = _face_profiles_of(feature)
    sketch_name = None
    try:
        sketch_name = feature.profile.parentSketch.name
    except Exception:
        sketch_name = None
    if not sketch_name or sketch_name not in curves_for_sketch:
        for profile in profile_objects:
            for name in _profile_sketch_names(profile):
                if name in curves_for_sketch:
                    sketch_name = name
                    break
            if sketch_name in curves_for_sketch:
                break
    base = {
        'kind': 'feature',
        'type': 'extrude',
        'id': feature_id(feature, index),
        'name': feature.name or 'Extrude',
    }
    text_profiles = []
    if not profile_objects:
        # Check if the extrude profile is a SketchText (or ObjectCollection containing SketchText(s))
        raw_p = None
        try:
            raw_p = feature.profile
        except Exception:
            raw_p = None
        st_list = []
        if raw_p is not None:
            single_st = adsk.fusion.SketchText.cast(raw_p)
            if single_st is not None:
                st_list.append(single_st)
            elif hasattr(raw_p, 'count') and hasattr(raw_p, 'item'):
                try:
                    for pi in range(int(raw_p.count)):
                        item_st = adsk.fusion.SketchText.cast(raw_p.item(pi))
                        if item_st is not None:
                            st_list.append(item_st)
                except Exception:
                    pass
        if st_list:
            try:
                sk_st = st_list[0].parentSketch
                if sk_st is not None and sk_st.name in curves_for_sketch:
                    sketch_name = sk_st.name
                    st_col = getattr(sk_st, 'sketchTexts', None)
                    for st in st_list:
                        matched_ti = 0
                        if st_col is not None:
                            st_tok = getattr(st, 'entityToken', None)
                            for ti in range(int(st_col.count)):
                                cand = st_col.item(ti)
                                if (st_tok and getattr(cand, 'entityToken', None) == st_tok) or cand == st:
                                    matched_ti = ti
                                    break
                        text_profiles.append({'curves': [], 'textIndex': matched_ti})
            except Exception:
                text_profiles = []
    face_profiles = []
    for bf in face_profile_objects:
        ft = _dump_face_target(bf)
        if ft:
            face_profiles.append(ft)
    if not profile_objects and not text_profiles and not face_profiles:
        return unsupported(
            feature,
            index,
            'Extrude %s: Kerno could not read the profiles it was built from. [%s]'
            % (feature.name or '', _profile_report(feature.profile, curves_for_sketch)),
        )
    if (profile_objects or text_profiles) and (not sketch_name or sketch_name not in curves_for_sketch):
        return unsupported(
            feature,
            index,
            'Extrude %s: none of its profile curves belong to a sketch this export read (%d sketch(es) on the timeline). It is probably built in another component, which is not read yet. [%s]'
            % (feature.name or '', len(curves_for_sketch), _profile_report(feature.profile, curves_for_sketch)),
        )
    curves = curves_for_sketch[sketch_name] if (sketch_name and sketch_name in curves_for_sketch) else []
    profiles = list(text_profiles)
    for item in profile_objects:
        indexes = profile_curves(item, curves)
        if indexes is None:
            return unsupported(
                feature,
                index,
                'Extrude %s: Kerno could not match one of its profiles to the sketch curves it came from. [%s]'
                % (feature.name or '', _profile_report(item, curves_for_sketch)),
            )
        entry = {'curves': indexes}
        # The area tells Kerno which region Fusion meant even when the sketch has two
        # curves lying on top of each other, which no curve list can express.
        try:
            area = float(item.areaProperties().area)
            if area > 0:
                entry['area'] = round(area * 100.0, 3)
        except Exception:
            pass
        profiles.append(entry)

    extent_type = ''
    span = 'one'
    try:
        extent = feature.extentType
        if extent == adsk.fusion.FeatureExtentTypes.TwoSidesFeatureExtentType:
            span = 'two'
        elif extent == adsk.fusion.FeatureExtentTypes.SymmetricFeatureExtentType:
            span = 'symmetric'
        elif extent == adsk.fusion.FeatureExtentTypes.AllFeatureExtentType:
            return unsupported(feature, index, 'Extrude %s is a "through all". Kerno extrudes a distance, so give it one.' % (feature.name or ''))
        else:
            extent_type = str(extent)
    except Exception:
        extent_type = ''
    if span == 'one' and ('TwoSides' in extent_type):
        span = 'two'
    elif span == 'one' and 'Symmetric' in extent_type:
        span = 'symmetric'

    distance = None
    distance2 = None
    try:
        distance = expression_of(feature.extentOne.distance)
    except Exception:
        distance = None
    if distance is None:
        distance = parameter_expression(feature, ['distance', 'distanceone', 'extent'])
    sketch_obj = None
    try:
        sketch_obj = profile_objects[0].parentSketch if profile_objects else feature.profile.parentSketch
    except Exception:
        try:
            sketch_obj = feature.profile.parentSketch
        except Exception:
            sketch_obj = None

    if distance is None:
        # Handle To-Entity extrudes (e.g. To Object / To Face / To Plane) by projecting the
        # target entity onto the sketch plane normal, or From-Object / Through-All extents.
        try:
            ext1 = getattr(feature, 'extentOne', None)
            target_ent = getattr(ext1, 'entity', None)
            if target_ent is not None and sketch_obj is not None:
                sk_frame = _frame_of(sketch_obj) or {}
                orig = sk_frame.get('origin') or [0.0, 0.0, 0.0]
                norm = sk_frame.get('normal') or [0.0, 0.0, 1.0]
                proj = None
                # When "To Object" targets a BRepBody (e.g. a through-body cut to Body1),
                # project all 8 bounding-box corners along the sketch normal and take the
                # far extent so the cut passes cleanly through the entire body instead of
                # stopping halfway at the body's midpoint.
                if adsk.fusion.BRepBody.cast(target_ent) is not None:
                    try:
                        bb = target_ent.boundingBox
                        min_p = 1e9
                        max_p = -1e9
                        for bx in (mm(bb.minPoint.x), mm(bb.maxPoint.x)):
                            for by in (mm(bb.minPoint.y), mm(bb.maxPoint.y)):
                                for bz in (mm(bb.minPoint.z), mm(bb.maxPoint.z)):
                                    p = (
                                        (bx - orig[0]) * norm[0]
                                        + (by - orig[1]) * norm[1]
                                        + (bz - orig[2]) * norm[2]
                                    )
                                    if p < min_p:
                                        min_p = p
                                    if p > max_p:
                                        max_p = p
                        if max_p > min_p + 1e-4:
                            proj = max_p if abs(max_p) >= abs(min_p) else min_p
                    except Exception:
                        proj = None
                if proj is None:
                    pt = None
                    for getter in (
                        lambda e: point_mm(e.centroid),
                        lambda e: point_mm(e.geometry.origin),
                        lambda e: point_mm(e.geometry),
                        lambda e: point_mm(e.pointOnFace),
                    ):
                        if pt is not None:
                            break
                        try:
                            pt = getter(target_ent)
                        except Exception:
                            pass
                    if pt is None:
                        try:
                            bb = target_ent.boundingBox
                            pt = [
                                mm((bb.minPoint.x + bb.maxPoint.x) * 0.5),
                                mm((bb.minPoint.y + bb.maxPoint.y) * 0.5),
                                mm((bb.minPoint.z + bb.maxPoint.z) * 0.5),
                            ]
                        except Exception:
                            pass
                    if pt is not None:
                        proj = (
                            (pt[0] - orig[0]) * norm[0]
                            + (pt[1] - orig[1]) * norm[1]
                            + (pt[2] - orig[2]) * norm[2]
                        )
                if proj is not None:
                    off = 0.0
                    try:
                        off_param = getattr(ext1, 'offset', None)
                        if off_param is not None:
                            off = mm(off_param.value)
                    except Exception:
                        off = 0.0
                    total = proj + off
                    if abs(total) > 1e-4:
                        distance = '%.6g mm' % total
        except Exception:
            pass
    if distance is None:
        # Last resort: roll AFTER the feature so its generated faces/bodies exist, then measure
        # their bounding box along the sketch plane normal (covers To-Entity / All / Start-Offset).
        tlo = getattr(feature, 'timelineObject', None)
        rolled_after = False
        diag_fc = -1
        diag_bc = -1
        try:
            if tlo is not None:
                tlo.rollTo(False)
                rolled_after = True
            if sketch_obj is not None:
                sk_frame = _frame_of(sketch_obj) or {}
                orig = sk_frame.get('origin') or [0.0, 0.0, 0.0]
                norm = sk_frame.get('normal') or [0.0, 0.0, 1.0]
                boxes = []
                f_faces = getattr(feature, 'faces', None)
                if f_faces is not None:
                    diag_fc = int(f_faces.count)
                    for fi in range(diag_fc):
                        try:
                            boxes.append(f_faces.item(fi).boundingBox)
                        except Exception:
                            pass
                if not boxes:
                    f_bodies = getattr(feature, 'bodies', None)
                    if f_bodies is not None:
                        diag_bc = int(f_bodies.count)
                        for bi in range(diag_bc):
                            try:
                                boxes.append(f_bodies.item(bi).boundingBox)
                            except Exception:
                                pass
                if boxes:
                    min_p = 1e9
                    max_p = -1e9
                    for bb in boxes:
                        for bx in (mm(bb.minPoint.x), mm(bb.maxPoint.x)):
                            for by in (mm(bb.minPoint.y), mm(bb.maxPoint.y)):
                                for bz in (mm(bb.minPoint.z), mm(bb.maxPoint.z)):
                                    p = (bx - orig[0]) * norm[0] + (by - orig[1]) * norm[1] + (bz - orig[2]) * norm[2]
                                    if p < min_p:
                                        min_p = p
                                    if p > max_p:
                                        max_p = p
                    if max_p > min_p + 1e-4:
                        signed_dist = max_p if abs(max_p) >= abs(min_p) else min_p
                        if abs(signed_dist) > 1e-4:
                            distance = '%.6g mm' % signed_dist
        except Exception as err:
            diag_fc = -2
        finally:
            if rolled_after and tlo is not None:
                try:
                    tlo.rollTo(True)
                except Exception:
                    pass
    if distance is None:
        ext1 = getattr(feature, 'extentOne', None)
        ext1_name = type(ext1).__name__
        ent_name = type(getattr(ext1, 'entity', None)).__name__ if ext1 is not None else 'None'
        return unsupported(
            feature,
            index,
            'Extrude %s has a distance Kerno could not read. [ext1=%s,ent=%s,fc=%s,bc=%s]'
            % (feature.name or '', ext1_name, ent_name, diag_fc, diag_bc),
        )
    if span == 'two':
        try:
            distance2 = expression_of(feature.extentTwo.distance)
        except Exception:
            distance2 = None
        if distance2 is None:
            distance2 = parameter_expression(feature, ['distance2', 'distancetwo'])

    negative = False
    try:
        negative = feature.extentDirection == adsk.fusion.ExtentDirections.NegativeExtentDirection
    except Exception:
        negative = False

    operation = 'new'
    try:
        fusion_operation = feature.operation
        if fusion_operation == adsk.fusion.FeatureOperations.JoinFeatureOperation:
            operation = 'join'
        elif fusion_operation == adsk.fusion.FeatureOperations.CutFeatureOperation:
            operation = 'cut'
        elif fusion_operation == adsk.fusion.FeatureOperations.IntersectFeatureOperation:
            return unsupported(feature, index, 'Extrude %s is an Intersect. Kerno extrudes join, cut, or new only.' % (feature.name or ''))
    except Exception:
        pass

    if negative and not distance.strip().startswith('-'):
        distance = '-(%s)' % distance

    base.update(
        {
            'sketchStepId': 'sketch:%s' % sketch_name,
            'sketchName': sketch_name,
            'profiles': profiles,
            'distance': distance,
            'span': span,
            'operation': operation,
        }
    )
    if span == 'two' and distance2:
        base['distance2'] = distance2
    # Export startOffset for OffsetStartDefinition / FromEntityStartDefinition extrudes
    # (computed before taper fallback so sideFaces depth-slab filtering accounts for startOffset).
    try:
        se = getattr(feature, 'startExtent', None)
        if se is not None and sketch_obj is not None:
            se_type = getattr(se, 'objectType', '') or type(se).__name__
            if 'OffsetStart' in se_type or 'FromEntityStart' in se_type:
                sk_frame = _frame_of(sketch_obj) or {}
                orig = sk_frame.get('origin') or [0.0, 0.0, 0.0]
                norm = sk_frame.get('normal') or [0.0, 0.0, 1.0]
                start_off = 0.0
                start_ent = getattr(se, 'entity', None)
                if start_ent is not None:
                    pt = None
                    for getter in (
                        lambda e: point_mm(e.centroid),
                        lambda e: point_mm(e.geometry.origin),
                        lambda e: point_mm(e.geometry),
                        lambda e: point_mm(e.pointOnFace),
                    ):
                        if pt is not None:
                            break
                        try:
                            pt = getter(start_ent)
                        except Exception:
                            pass
                    if pt is None:
                        try:
                            bb = start_ent.boundingBox
                            pt = [
                                mm((bb.minPoint.x + bb.maxPoint.x) * 0.5),
                                mm((bb.minPoint.y + bb.maxPoint.y) * 0.5),
                                mm((bb.minPoint.z + bb.maxPoint.z) * 0.5),
                            ]
                        except Exception:
                            pass
                    if pt is not None:
                        start_off += (
                            (pt[0] - orig[0]) * norm[0]
                            + (pt[1] - orig[1]) * norm[1]
                            + (pt[2] - orig[2]) * norm[2]
                        )
                try:
                    off_p = getattr(se, 'offset', None)
                    if off_p is not None:
                        start_off += mm(off_p.value)
                except Exception:
                    pass
                if abs(start_off) > 1e-4:
                    base['startOffset'] = round(start_off, 6)
    except Exception:
        pass
    # Export taper angle(s) in degrees (Fusion stores ModelParameter angle values in radians).
    # Note: Fusion often returns None for taperAngleOne while the timeline is rolled BEFORE the feature.
    try:
        import math
        def _read_taper_deg(feat, attr_name, ext_name):
            p = getattr(feat, attr_name, None)
            if p is None:
                p = getattr(getattr(feat, ext_name, None), 'taperAngle', None)
            if p is not None:
                return math.degrees(float(p.value))
            return None

        deg1 = _read_taper_deg(feature, 'taperAngleOne', 'extentOne')
        deg2 = _read_taper_deg(feature, 'taperAngleTwo', 'extentTwo') if span == 'two' else None
        if deg1 is None or abs(deg1) <= 1e-4:
            tlo_t = getattr(feature, 'timelineObject', None)
            if tlo_t is not None:
                try:
                    tlo_t.rollTo(False)
                    d_after = _read_taper_deg(feature, 'taperAngleOne', 'extentOne')
                    if d_after is None or abs(d_after) <= 1e-4:
                        d_after = _read_taper_deg(feature, 'taperAngle', 'extentOne')
                    if d_after is not None and abs(d_after) > 1e-4:
                        deg1 = d_after
                    if deg1 is None or abs(deg1) <= 1e-4:
                        # Fallback: inspect sideFaces tilt relative to sketch normal.
                        # Filter to faces whose pointOnFace lies inside this extrude's own
                        # depth slab (so joined adjacent slanted faces outside the slab are
                        # ignored) and include vertical (0 deg) side faces so a mix of vertical
                        # and merged slanted faces never invents a taper.
                        try:
                            sk_frame = _frame_of(sketch_obj) if sketch_obj is not None else None
                            sn = (sk_frame or {}).get('normal')
                            so = (sk_frame or {}).get('origin')
                            sf_col = getattr(feature, 'sideFaces', None)
                            if sn and sf_col is not None and int(sf_col.count) > 0:
                                slab_lo = None
                                slab_hi = None
                                try:
                                    d1_p = getattr(getattr(feature, 'extentOne', None), 'distance', None)
                                    if d1_p is not None and so:
                                        d1_mm = mm(float(d1_p.value))
                                        if negative and d1_mm > 0:
                                            d1_mm = -d1_mm
                                        s_off = float(base.get('startOffset') or 0.0)
                                        if span == 'symmetric':
                                            slab_lo = s_off - abs(d1_mm)
                                            slab_hi = s_off + abs(d1_mm)
                                        elif span == 'two':
                                            d2_p = getattr(getattr(feature, 'extentTwo', None), 'distance', None)
                                            d2_mm = mm(float(d2_p.value)) if d2_p is not None else 0.0
                                            slab_lo = min(s_off, s_off + d1_mm, s_off - abs(d2_mm))
                                            slab_hi = max(s_off, s_off + d1_mm, s_off + abs(d2_mm))
                                        else:
                                            slab_lo = min(s_off, s_off + d1_mm)
                                            slab_hi = max(s_off, s_off + d1_mm)
                                except Exception:
                                    slab_lo = None
                                    slab_hi = None

                                angles = []
                                for sfi in range(int(sf_col.count)):
                                    sf = sf_col.item(sfi)
                                    pt = sf.pointOnFace
                                    if slab_lo is not None and so:
                                        along = (
                                            (mm(pt.x) - so[0]) * sn[0]
                                            + (mm(pt.y) - so[1]) * sn[1]
                                            + (mm(pt.z) - so[2]) * sn[2]
                                        )
                                        if along < slab_lo - 0.1 or along > slab_hi + 0.1:
                                            continue
                                    ok_n, nrm = sf.evaluator.getNormalAtPoint(pt)
                                    if ok_n and nrm is not None:
                                        nrm.normalize()
                                        dot = float(nrm.x) * sn[0] + float(nrm.y) * sn[1] + float(nrm.z) * sn[2]
                                        if abs(dot) >= 0.99:
                                            continue
                                        if abs(dot) <= 1e-4:
                                            angles.append(0.0)
                                        else:
                                            # Positive dot with extrusion direction means face tilts inward (negative taper)
                                            sign_dir = -1.0 if negative else 1.0
                                            ang = -math.degrees(math.asin(max(-1.0, min(1.0, dot * sign_dir))))
                                            angles.append(ang)
                                if angles:
                                    # Only apply if ALL in-slab side faces agree on the same non-zero taper angle
                                    med = sorted(angles)[len(angles) // 2]
                                    if abs(med) > 1e-4 and all(abs(a - med) < 0.5 for a in angles):
                                        deg1 = round(med, 4)
                        except Exception:
                            pass
                    if span == 'two' and deg2 is None:
                        deg2 = _read_taper_deg(feature, 'taperAngleTwo', 'extentTwo')
                finally:
                    try:
                        tlo_t.rollTo(True)
                    except Exception:
                        pass
        if deg1 is not None and abs(deg1) > 1e-4:
            base['taper'] = '%.6g deg' % deg1
        if span == 'two' and deg2 is not None and abs(deg2) > 1e-4:
            base['taper2'] = '%.6g deg' % deg2
    except Exception:
        pass
    if span == 'symmetric':
        sym_full = True
        try:
            ext1 = getattr(feature, 'extentOne', None)
            if ext1 is not None and hasattr(ext1, 'isFullLength'):
                sym_full = bool(ext1.isFullLength)
        except Exception:
            pass
        base['symmetricFullLength'] = sym_full
        if sym_full:
            base['note'] = 'Fusion symmetric extrudes are measured across the whole width.'
    # A join or cut lands in a particular body. Kerno would otherwise pick whichever body
    # it made last, which is how a join ended up cutting into nothing.
    if operation in ('join', 'cut'):
        participants = _bodies_of(feature)
        if participants:
            base['targets'] = participants
    if face_profiles:
        base['faceProfiles'] = face_profiles
    return base


def _extract_axis_world(axis_ent, curves_for_sketch):
    """Extract a revolve axis in world mm: { origin, end, direction, datum?, sketchName?, curveIndex? }."""
    import math
    if axis_ent is None:
        return None
    out = {}
    # 1. Datum / ConstructionAxis
    try:
        caxis = adsk.fusion.ConstructionAxis.cast(axis_ent)
    except Exception:
        caxis = None
    if caxis is not None:
        try:
            nm = (caxis.name or '').strip().lower()
            if nm in ('x axis', 'xaxis', 'x'):
                out['datum'] = 'x'
            elif nm in ('y axis', 'yaxis', 'y'):
                out['datum'] = 'y'
            elif nm in ('z axis', 'zaxis', 'z'):
                out['datum'] = 'z'
            g = caxis.geometry
            orig = point_mm(g.origin)
            d = g.direction
            dlen = math.sqrt(float(d.x) ** 2 + float(d.y) ** 2 + float(d.z) ** 2) or 1.0
            direction = [round(float(d.x) / dlen, 8), round(float(d.y) / dlen, 8), round(float(d.z) / dlen, 8)]
            out['origin'] = orig
            out['direction'] = direction
            out['end'] = [round(orig[0] + direction[0] * 10.0, 6), round(orig[1] + direction[1] * 10.0, 6), round(orig[2] + direction[2] * 10.0, 6)]
            return out
        except Exception:
            pass

    # 2. SketchLine (use worldGeometry for world mm coordinates; also match sketch curve index)
    try:
        sline = adsk.fusion.SketchLine.cast(axis_ent)
    except Exception:
        sline = None
    if sline is not None:
        try:
            wg = sline.worldGeometry
            p0 = point_mm(wg.startPoint)
            p1 = point_mm(wg.endPoint)
            dx, dy, dz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
            dlen = math.sqrt(dx * dx + dy * dy + dz * dz)
            if dlen > 1e-7:
                out['origin'] = p0
                out['end'] = p1
                out['direction'] = [round(dx / dlen, 8), round(dy / dlen, 8), round(dz / dlen, 8)]
                try:
                    sk_name = sline.parentSketch.name
                    if sk_name in curves_for_sketch:
                        out['sketchName'] = sk_name
                        out['sketchStepId'] = 'sketch:%s' % sk_name
                        ci = curve_index_for(entity_geometry(sline), curves_for_sketch[sk_name])
                        if ci >= 0:
                            out['curveIndex'] = ci
                except Exception:
                    pass
                return out
        except Exception:
            pass

    # 3. BRepEdge (linear)
    try:
        bedge = adsk.fusion.BRepEdge.cast(axis_ent)
    except Exception:
        bedge = None
    if bedge is not None:
        try:
            g = bedge.geometry
            p0 = point_mm(g.startPoint)
            p1 = point_mm(g.endPoint)
            dx, dy, dz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
            dlen = math.sqrt(dx * dx + dy * dy + dz * dz)
            if dlen > 1e-7:
                out['origin'] = p0
                out['end'] = p1
                out['direction'] = [round(dx / dlen, 8), round(dy / dlen, 8), round(dz / dlen, 8)]
                return out
        except Exception:
            pass

    # 4. Generic fallback (worldGeometry or geometry with origin+direction or startPoint+endPoint)
    for attr in ('worldGeometry', 'geometry'):
        g = getattr(axis_ent, attr, None)
        if g is None:
            continue
        try:
            if hasattr(g, 'startPoint') and hasattr(g, 'endPoint'):
                p0 = point_mm(g.startPoint)
                p1 = point_mm(g.endPoint)
                dx, dy, dz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
                dlen = math.sqrt(dx * dx + dy * dy + dz * dz)
                if dlen > 1e-7:
                    return {'origin': p0, 'end': p1, 'direction': [round(dx / dlen, 8), round(dy / dlen, 8), round(dz / dlen, 8)]}
            if hasattr(g, 'origin') and hasattr(g, 'direction'):
                p0 = point_mm(g.origin)
                d = g.direction
                dlen = math.sqrt(float(d.x) ** 2 + float(d.y) ** 2 + float(d.z) ** 2)
                if dlen > 1e-7:
                    direction = [round(float(d.x) / dlen, 8), round(float(d.y) / dlen, 8), round(float(d.z) / dlen, 8)]
                    return {
                        'origin': p0,
                        'end': [round(p0[0] + direction[0] * 10.0, 6), round(p0[1] + direction[1] * 10.0, 6), round(p0[2] + direction[2] * 10.0, 6)],
                        'direction': direction,
                    }
        except Exception:
            continue
    return None


def _loft_end_condition_name(section):
    """Map Fusion LoftEndCondition to Kerno's 'free' | 'direction' | 'tangent'."""
    try:
        ec = getattr(section, 'endCondition', None)
        if ec is None:
            return 'free'
        otype = str(getattr(ec, 'objectType', '') or '')
        if 'DirectionLoftEndCondition' in otype:
            return 'direction'
        if 'TangentLoftEndCondition' in otype or 'SmoothLoftEndCondition' in otype:
            return 'tangent'
    except Exception:
        pass
    return 'free'


def serialize_loft(feature, index, curves_for_sketch):
    """Serialize a Fusion LoftFeature into a manifest step."""
    loft_sections = getattr(feature, 'loftSections', None)
    if loft_sections is None or int(loft_sections.count) < 2:
        return unsupported(
            feature,
            index,
            'Loft %s: fewer than 2 loft sections could be read.' % (feature.name or ''),
        )

    sections = []
    start_cond = 'free'
    end_cond = 'free'
    sec_count = int(loft_sections.count)

    for si in range(sec_count):
        try:
            sec = loft_sections.item(si)
        except Exception:
            return unsupported(
                feature,
                index,
                'Loft %s: could not read section %d.' % (feature.name or '', si + 1),
            )
        if si == 0:
            start_cond = _loft_end_condition_name(sec)
        if si == sec_count - 1:
            end_cond = _loft_end_condition_name(sec)

        ent = None
        try:
            ent = sec.entity
        except Exception:
            ent = None
        if ent is None:
            return unsupported(
                feature,
                index,
                'Loft %s: section %d has no readable entity.' % (feature.name or '', si + 1),
            )

        # Case 1: Planar BRepFace section
        bf = adsk.fusion.BRepFace.cast(ent)
        if bf is not None:
            ft = _dump_face_target(bf)
            if not ft:
                return unsupported(
                    feature,
                    index,
                    'Loft %s: section %d BRepFace could not be serialized.' % (feature.name or '', si + 1),
                )
            sections.append({'kind': 'face', 'face': ft})
            continue

        # Case 2: Sketch Profile (or collection of profiles)
        prof_objs = _unwrap_profiles(ent)
        if not prof_objs and hasattr(ent, 'profileLoops'):
            prof_objs = [ent]
        if prof_objs:
            sketch_name = None
            try:
                sketch_name = prof_objs[0].parentSketch.name
            except Exception:
                sketch_name = None
            if not sketch_name or sketch_name not in curves_for_sketch:
                for p in prof_objs:
                    for name in _profile_sketch_names(p):
                        if name in curves_for_sketch:
                            sketch_name = name
                            break
                    if sketch_name in curves_for_sketch:
                        break
            if not sketch_name or sketch_name not in curves_for_sketch:
                return unsupported(
                    feature,
                    index,
                    'Loft %s: section %d profile sketch was not found in exported sketches.'
                    % (feature.name or '', si + 1),
                )
            curves = curves_for_sketch[sketch_name]
            profiles = []
            for p in prof_objs:
                indexes = profile_curves(p, curves)
                if indexes is None:
                    return unsupported(
                        feature,
                        index,
                        'Loft %s: could not match section %d profile to sketch curves in %s.'
                        % (feature.name or '', si + 1, sketch_name),
                    )
                entry = {'curves': indexes}
                try:
                    area = float(p.areaProperties().area)
                    if area > 0:
                        entry['area'] = round(area * 100.0, 3)
                except Exception:
                    pass
                profiles.append(entry)
            sections.append(
                {
                    'kind': 'profile',
                    'sketchStepId': 'sketch:%s' % sketch_name,
                    'sketchName': sketch_name,
                    'profiles': profiles,
                }
            )
            continue

        return unsupported(
            feature,
            index,
            'Loft %s: section %d has unsupported entity type (%s).'
            % (feature.name or '', si + 1, str(getattr(ent, 'objectType', type(ent).__name__))),
        )

    operation = 'new'
    try:
        fusion_operation = feature.operation
        if fusion_operation == adsk.fusion.FeatureOperations.JoinFeatureOperation:
            operation = 'join'
        elif fusion_operation == adsk.fusion.FeatureOperations.CutFeatureOperation:
            operation = 'cut'
        elif fusion_operation == adsk.fusion.FeatureOperations.IntersectFeatureOperation:
            operation = 'intersect'
    except Exception:
        pass

    closed = False
    try:
        closed = bool(getattr(feature, 'isClosed', False))
    except Exception:
        pass

    base = {
        'kind': 'feature',
        'type': 'loft',
        'id': feature_id(feature, index),
        'name': feature.name or 'Loft',
        'sections': sections,
        'start': start_cond,
        'end': end_cond,
        'closed': closed,
        'operation': operation,
    }
    if operation in ('join', 'cut', 'intersect'):
        participants = _bodies_of(feature)
        if participants:
            base['targets'] = participants
    return base


def serialize_revolve(feature, index, curves_for_sketch):
    """Serialize a Fusion RevolveFeature into a manifest step."""
    import math
    profile_objects = _profiles_of(feature)
    sketch_name = None
    try:
        sketch_name = feature.profile.parentSketch.name
    except Exception:
        sketch_name = None
    if not sketch_name or sketch_name not in curves_for_sketch:
        for profile in profile_objects:
            for name in _profile_sketch_names(profile):
                if name in curves_for_sketch:
                    sketch_name = name
                    break
            if sketch_name in curves_for_sketch:
                break
    if not profile_objects:
        return unsupported(feature, index, 'Revolve %s: Kerno could not read its profile.' % (feature.name or ''))
    if not sketch_name or sketch_name not in curves_for_sketch:
        return unsupported(feature, index, 'Revolve %s: profile sketch could not be matched.' % (feature.name or ''))

    curves = curves_for_sketch[sketch_name]
    profiles = []
    for item in profile_objects:
        indexes = profile_curves(item, curves)
        if indexes is None:
            return unsupported(feature, index, 'Revolve %s: could not match profile curves to sketch.' % (feature.name or ''))
        entry = {'curves': indexes}
        try:
            area = float(item.areaProperties().area)
            if area > 0:
                entry['area'] = round(area * 100.0, 3)
        except Exception:
            pass
        profiles.append(entry)

    axis_info = None
    try:
        axis_info = _extract_axis_world(feature.axis, curves_for_sketch)
    except Exception:
        axis_info = None
    if not axis_info:
        return unsupported(feature, index, 'Revolve %s: Kerno could not read its axis.' % (feature.name or ''))

    def _angle_deg_str(param):
        if param is None:
            return None
        try:
            return '%.6g deg' % math.degrees(float(param.value))
        except Exception:
            pass
        try:
            expr = param.expression
            if expr:
                return expr
        except Exception:
            pass
        return None

    span = 'one'
    angle = None
    angle2 = None
    negative = False
    is_symmetric = False

    def _read_extents():
        nonlocal span, angle, angle2, negative, is_symmetric
        ext = getattr(feature, 'extentDefinition', None)
        ext_name = (getattr(ext, 'objectType', '') or type(ext).__name__) if ext is not None else ''
        if 'FullExtent' in ext_name:
            span = 'one'
            angle = '360 deg'
            return
        if 'AngleExtent' in ext_name and ext is not None:
            a = _angle_deg_str(getattr(ext, 'angle', None))
            if a is not None:
                angle = a
            try:
                is_symmetric = bool(getattr(ext, 'isSymmetric', False))
            except Exception:
                is_symmetric = False
            try:
                if ext.direction == adsk.fusion.ExtentDirections.NegativeExtentDirection:
                    negative = True
            except Exception:
                pass
            if is_symmetric:
                span = 'two'
                angle2 = angle
            return
        ext1 = getattr(feature, 'extentOne', None)
        ext2 = getattr(feature, 'extentTwo', None)
        if ext1 is not None and ext2 is not None:
            a1 = _angle_deg_str(getattr(ext1, 'angle', None))
            a2 = _angle_deg_str(getattr(ext2, 'angle', None))
            if a1 is not None and a2 is not None:
                span = 'two'
                angle = a1
                angle2 = a2
                return
        if ext1 is not None:
            a1 = _angle_deg_str(getattr(ext1, 'angle', None))
            if a1 is not None:
                angle = a1

    _read_extents()
    if angle is None:
        tlo = getattr(feature, 'timelineObject', None)
        if tlo is not None:
            try:
                tlo.rollTo(False)
                _read_extents()
            except Exception:
                pass
            finally:
                try:
                    tlo.rollTo(True)
                except Exception:
                    pass
    if angle is None:
        angle = '360 deg'

    if negative and span == 'one' and not str(angle).strip().startswith('-'):
        angle = '-(%s)' % angle

    operation = 'new'
    try:
        fop = feature.operation
        if fop == adsk.fusion.FeatureOperations.JoinFeatureOperation:
            operation = 'join'
        elif fop == adsk.fusion.FeatureOperations.CutFeatureOperation:
            operation = 'cut'
        elif fop == adsk.fusion.FeatureOperations.IntersectFeatureOperation:
            operation = 'intersect'
    except Exception:
        pass

    step = {
        'kind': 'feature',
        'type': 'revolve',
        'id': feature_id(feature, index),
        'name': feature.name or 'Revolve',
        'sketchStepId': 'sketch:%s' % sketch_name,
        'sketchName': sketch_name,
        'profiles': profiles,
        'axis': axis_info,
        'angle': angle,
        'span': span,
        'operation': operation,
    }
    if span == 'two' and angle2:
        step['angle2'] = angle2
    if operation in ('join', 'cut', 'intersect'):
        participants = _bodies_of(feature)
        if participants:
            step['targets'] = participants
    return step


def serialize_scale(design, feature, index):
    """Serialize a Fusion ScaleFeature into a manifest step (with pre/post bbox algebra fallback)."""
    targets = []
    try:
        inp = getattr(feature, 'inputEntities', None)
        if inp is not None:
            for b in _unwrap_bodies(inp):
                d = _describe_body(b)
                if d:
                    targets.append(d)
    except Exception:
        pass
    if not targets:
        targets = _bodies_of(feature)

    mode = 'uniform'
    factor = None
    sx = sy = sz = None
    anchor_pt = None

    def _read_scale_props():
        nonlocal mode, factor, sx, sy, sz, anchor_pt
        try:
            is_uni = bool(getattr(feature, 'isUniform', True))
            mode = 'uniform' if is_uni else 'nonUniform'
        except Exception:
            pass
        if mode == 'uniform':
            try:
                p = getattr(feature, 'scaleFactor', None)
                if p is not None:
                    factor = float(p.value)
            except Exception:
                pass
        else:
            try:
                px = getattr(feature, 'xScale', None)
                py = getattr(feature, 'yScale', None)
                pz = getattr(feature, 'zScale', None)
                if px is not None:
                    sx = float(px.value)
                if py is not None:
                    sy = float(py.value)
                if pz is not None:
                    sz = float(pz.value)
            except Exception:
                pass
        try:
            pt_ent = getattr(feature, 'point', None)
            if pt_ent is not None:
                for attr in ('worldGeometry', 'geometry'):
                    g = getattr(pt_ent, attr, None)
                    if g is not None and hasattr(g, 'x') and hasattr(g, 'y') and hasattr(g, 'z'):
                        anchor_pt = point_mm(g)
                        break
        except Exception:
            pass

    _read_scale_props()

    tlo = getattr(feature, 'timelineObject', None)
    if (not targets or (mode == 'uniform' and factor is None) or (mode == 'nonUniform' and (sx is None or sy is None or sz is None)) or anchor_pt is None) and tlo is not None:
        pre_bodies = []
        try:
            for b in design.rootComponent.bRepBodies:
                if b.isSolid:
                    d = _describe_body(b)
                    if d:
                        pre_bodies.append(d)
        except Exception:
            pass
        try:
            tlo.rollTo(False)
            _read_scale_props()
            post_bodies = []
            for b in design.rootComponent.bRepBodies:
                if b.isSolid:
                    d = _describe_body(b)
                    if d:
                        post_bodies.append(d)
            if not targets and pre_bodies:
                for pre in pre_bodies:
                    post = next((pb for pb in post_bodies if pb.get('name') == pre.get('name')), None)
                    if post and post.get('bbox') != pre.get('bbox'):
                        targets.append(pre)
            if targets and post_bodies:
                ref_pre = targets[0]
                ref_post = next((pb for pb in post_bodies if pb.get('name') == ref_pre.get('name')), None)
                if ref_post is None and len(post_bodies) == 1:
                    ref_post = post_bodies[0]
                if ref_post and ref_pre.get('bbox') and ref_post.get('bbox'):
                    b0 = ref_pre['bbox']
                    b1 = ref_post['bbox']
                    d0 = [b0[3] - b0[0], b0[4] - b0[1], b0[5] - b0[2]]
                    d1 = [b1[3] - b1[0], b1[4] - b1[1], b1[5] - b1[2]]
                    ratios = [d1[k] / d0[k] if d0[k] > 1e-6 else 1.0 for k in range(3)]
                    if mode == 'uniform' and factor is None:
                        factor = round(sum(ratios) / 3.0, 8)
                    elif mode == 'nonUniform':
                        if sx is None:
                            sx = round(ratios[0], 8)
                        if sy is None:
                            sy = round(ratios[1], 8)
                        if sz is None:
                            sz = round(ratios[2], 8)
                    if anchor_pt is None:
                        s_vec = [factor, factor, factor] if mode == 'uniform' else [sx or 1.0, sy or 1.0, sz or 1.0]
                        calc = []
                        ok_anchor = True
                        for k in range(3):
                            sk = s_vec[k]
                            if sk is None or abs(1.0 - sk) < 1e-6:
                                calc.append(round((b0[k] + b0[k + 3]) * 0.5, 6))
                            else:
                                p_lo = (b1[k] - sk * b0[k]) / (1.0 - sk)
                                p_hi = (b1[k + 3] - sk * b0[k + 3]) / (1.0 - sk)
                                if abs(p_lo - p_hi) > 0.5:
                                    ok_anchor = False
                                calc.append(round((p_lo + p_hi) * 0.5, 6))
                        if ok_anchor:
                            anchor_pt = calc
        except Exception:
            pass
        finally:
            try:
                tlo.rollTo(True)
            except Exception:
                pass

    if not targets:
        return unsupported(feature, index, 'Scale %s: Kerno could not read the bodies it scales.' % (feature.name or ''))
    if mode == 'uniform' and factor is None:
        return unsupported(feature, index, 'Scale %s: Kerno could not read its scale factor.' % (feature.name or ''))

    step = {
        'kind': 'feature',
        'type': 'scale',
        'id': feature_id(feature, index),
        'name': feature.name or 'Scale',
        'targets': targets,
        'mode': mode,
    }
    if mode == 'uniform':
        step['factor'] = '%.8g' % factor
    else:
        step['sx'] = '%.8g' % (sx if sx is not None else 1.0)
        step['sy'] = '%.8g' % (sy if sy is not None else 1.0)
        step['sz'] = '%.8g' % (sz if sz is not None else 1.0)
    if anchor_pt is not None:
        step['anchor'] = 'point'
        step['point'] = anchor_pt
    else:
        step['anchor'] = 'center'
    return step


def _expression_of_parameter(param):
    """A ModelParameter's own text, or the number in mm/degrees."""
    if param is None:
        return None
    try:
        expression = param.expression
        if expression:
            return expression
    except Exception:
        pass
    try:
        return '%g mm' % mm(param.value)
    except Exception:
        return None


def edge_sets_of(feature, kind=None):
    """Each edge set with its edges and its own size.

    Reading an edge set's edges needs the timeline rolled back to the feature, which is
    why these used to come back empty with 'Didn't roll editing feature back'.
    """
    sets = []
    try:
        collection = feature.edgeSets
        count = collection.count
    except Exception:
        return sets
    for set_index in range(count):
        try:
            edge_set = collection.item(set_index)
        except Exception:
            continue
        entry = {'edges': [], 'size': None, 'size2': None, 'flipped': _safe_bool(edge_set, 'isFlipped', False)}
        for attribute in ('radius', 'offsetOne', 'offsetTwo', 'chordLength', 'startRadius', 'endRadius', 'distance', 'distanceOne'):
            value = _expression_of_parameter(getattr(edge_set, attribute, None))
            if value:
                entry['size'] = value
                break
        value2 = _expression_of_parameter(getattr(edge_set, 'distanceTwo', None))
        if value2:
            entry['size2'] = value2
        def _collect_edges_from_set(es):
            found_edges = []
            try:
                edges_col = es.edges
                if edges_col is not None:
                    for ei in range(int(edges_col.count)):
                        found_edges.append(edges_col.item(ei))
            except Exception as error:
                _log_line('edge set %d of %s would not give its edges: %s' % (set_index, getattr(feature, 'name', '?'), error))
            if not found_edges:
                try:
                    inputs_col = getattr(es, 'edgeSetInputs', None)
                    if inputs_col is not None:
                        for ii in range(int(inputs_col.count)):
                            inp = inputs_col.item(ii)
                            # Input may be a BRepEdge, BRepFace, BRepLoop, or Feature.
                            if hasattr(inp, 'startVertex') and hasattr(inp, 'geometry'):
                                found_edges.append(inp)
                            elif hasattr(inp, 'edges'):
                                try:
                                    sub = inp.edges
                                    for si in range(int(sub.count)):
                                        found_edges.append(sub.item(si))
                                except Exception:
                                    pass
                except Exception:
                    pass
            return found_edges

        raw_edges = _collect_edges_from_set(edge_set)
        if not raw_edges:
            try:
                tlo = getattr(feature, 'timelineObject', None)
                if tlo is not None:
                    tlo.rollTo(True)
                    raw_edges = _collect_edges_from_set(edge_set)
            except Exception:
                pass
        seen_mids = set()
        for edge in raw_edges:
            try:
                evaluator = edge.geometry.evaluator
                ok, start_param, end_param = evaluator.getParameterExtents()
                point = evaluator.getPointAtParameter(start_param + (end_param - start_param) * 0.5)[1]
            except Exception:
                try:
                    point = edge.geometry.evaluate(0.5)[0]
                except Exception:
                    continue
            mid = point_mm(point)
            mkey = (round(mid[0], 3), round(mid[1], 3), round(mid[2], 3))
            if mkey in seen_mids:
                continue
            seen_mids.add(mkey)
            target = {'midpoint': mid}
            if kind == 'chamfer':
                target['faces'] = _edge_face_targets(edge)
            entry['edges'].append(target)
        sets.append(entry)
    return sets


def serialize_edges_feature(feature, index, kind):
    sets = edge_sets_of(feature, kind)
    targets = []
    sizes = []
    swapped = []
    for entry in sets:
        targets.extend(entry['edges'])
        sizes.append(entry)
        swapped.extend([bool(entry.get('flipped'))] * len(entry['edges']))
    if not targets:
        return unsupported(
            feature,
            index,
            '%s %s has no edges that could be read. [sets=%d]' % (kind.capitalize(), feature.name or '', len(sets)),
        )
    value = None
    for entry in sizes:
        if entry.get('size'):
            value = entry['size']
            break
    if value is None:
        value = parameter_expression(feature, ['radius', 'distance', 'distanceone'])
    if value is None:
        es_types = []
        try:
            col = feature.edgeSets
            for si in range(int(col.count)):
                es = col.item(si)
                es_types.append(getattr(es, 'objectType', None) or type(es).__name__)
        except Exception:
            pass
        return unsupported(
            feature,
            index,
            '%s %s has a size Kerno could not read. [es=%s]' % (kind.capitalize(), feature.name or '', ','.join(es_types)),
        )
    base = {
        'kind': 'feature',
        'type': kind,
        'id': feature_id(feature, index),
        'name': feature.name or kind.capitalize(),
        'edges': targets,
    }
    if kind == 'fillet':
        base['radius'] = value
        return base
    base['mode'] = 'equal'
    base['distance1'] = value
    second = None
    for entry in sizes:
        if entry.get('size2'):
            second = entry['size2']
            break
    if second:
        base['mode'] = 'twoDistance'
        base['distance2'] = second
        # Disambiguate which adjacent face actually received distance1 vs distance2 by
        # comparing the chamfer bevel face's normal against the two pre-chamfer adjacent
        # face normals. On a 90° corner cut by d1 along face A and d2 along face B, the
        # bevel normal satisfies |dot(n_bevel, n_A)| / |dot(n_bevel, n_B)| = d1 / d2, so
        # the face with the larger |dot| always received max(d1, d2).
        try:
            d1_mm = None
            d2_mm = None
            es_col = getattr(feature, 'edgeSets', None)
            if es_col is not None and int(es_col.count) > 0:
                es0 = es_col.item(0)
                p1 = getattr(es0, 'distanceOne', None)
                p2 = getattr(es0, 'distanceTwo', None)
                if p1 is not None and p2 is not None:
                    d1_mm = float(p1.value) * 10.0
                    d2_mm = float(p2.value) * 10.0
            # Step timeline past the chamfer so feature.faces exposes the bevel face normals.
            tlo = getattr(feature, 'timelineObject', None)
            if tlo is not None:
                try:
                    tlo.rollTo(False)
                except Exception:
                    pass
            bevel_faces = []
            f_col = getattr(feature, 'faces', None)
            if f_col is not None:
                for fi in range(int(f_col.count)):
                    bf = f_col.item(fi)
                    try:
                        pt = bf.pointOnFace
                        ok_n, nrm = bf.evaluator.getNormalAtPoint(pt)
                        if ok_n and nrm is not None:
                            nrm.normalize()
                            bevel_faces.append((point_mm(pt), [float(nrm.x), float(nrm.y), float(nrm.z)]))
                    except Exception:
                        continue
            if d1_mm is not None and d2_mm is not None and abs(d1_mm - d2_mm) > 1e-4 and bevel_faces:
                for ti, t in enumerate(targets):
                    t_faces = t.get('faces') or []
                    mid = t.get('midpoint')
                    if len(t_faces) < 2 or not mid:
                        continue
                    n0 = t_faces[0].get('normal')
                    n1 = t_faces[1].get('normal')
                    if not n0 or not n1:
                        continue
                    best_bn = None
                    best_d2 = float('inf')
                    for bpt, bn in bevel_faces:
                        dd = (bpt[0] - mid[0]) ** 2 + (bpt[1] - mid[1]) ** 2 + (bpt[2] - mid[2]) ** 2
                        if dd < best_d2:
                            best_d2 = dd
                            best_bn = bn
                    if best_bn is not None:
                        dot0 = abs(best_bn[0] * n0[0] + best_bn[1] * n0[1] + best_bn[2] * n0[2])
                        dot1 = abs(best_bn[0] * n1[0] + best_bn[1] * n1[1] + best_bn[2] * n1[2])
                        if abs(dot0 - dot1) > 1e-3:
                            d1_on_face0 = (dot0 > dot1) if (d1_mm > d2_mm) else (dot0 < dot1)
                            swapped[ti] = d1_on_face0
        except Exception:
            pass
    if kind == 'chamfer' and any(swapped):
        base['swapped'] = swapped
    return base


def _describe_body(body):
    """Where a body is, in the terms that find it again in Kerno."""
    entry = {'name': getattr(body, 'name', '') or ''}
    try:
        entry['centroid'] = point_mm(body.physicalProperties.centroid)
    except Exception:
        try:
            box = body.preciseBoundingBox
            entry['centroid'] = [
                mm((box.minPoint.x + box.maxPoint.x) / 2.0),
                mm((box.minPoint.y + box.maxPoint.y) / 2.0),
                mm((box.minPoint.z + box.maxPoint.z) / 2.0),
            ]
        except Exception:
            return None
    try:
        box = body.preciseBoundingBox
        entry['bbox'] = [
            mm(box.minPoint.x),
            mm(box.minPoint.y),
            mm(box.minPoint.z),
            mm(box.maxPoint.x),
            mm(box.maxPoint.y),
            mm(box.maxPoint.z),
        ]
    except Exception:
        pass
    return entry


def _unwrap_bodies(source):
    """Bodies out of a BRepBody, a BRepBodies collection, or an ObjectCollection."""
    if source is None:
        return []
    if hasattr(source, 'count') and hasattr(source, 'item'):
        out = []
        try:
            for index in range(source.count):
                out.append(source.item(index))
        except Exception:
            pass
        return out
    return [source]


def _bodies_of(feature):
    """The bodies a feature grabbed, with the box that finds them again in Kerno."""
    try:
        bodies = feature.bodies
    except Exception:
        return []
    found = []
    for body in _unwrap_bodies(bodies):
        described = _describe_body(body)
        if described:
            found.append(described)
    return found


def serialize_bodies_feature(feature, index, kind):
    """Copy bodies in place, or remove them. Fusion does the offset with a later Move."""
    targets = _bodies_of(feature)
    if not targets and kind == 'copy':
        # A copy feature's input is not in its bodies: bodies is the result, and it is
        # empty until the feature has built. sourceBody holds the one it copied.
        try:
            source = feature.sourceBody
        except Exception:
            source = None
        for body in _unwrap_bodies(source):
            described = _describe_body(body)
            if described:
                targets.append(described)
    if not targets:
        return unsupported(
            feature,
            index,
            '%s %s: Kerno could not read the bodies it uses.'
            % (kind.capitalize(), feature.name or ''),
        )
    return {
        'kind': 'feature',
        'type': 'copypastebody' if kind == 'copy' else 'remove',
        'id': feature_id(feature, index),
        'name': feature.name or kind.capitalize(),
        'targets': targets,
    }


def _unwrap_faces(source):
    """Faces out of a BRepFaces collection, a SWIG face vector, or one face."""
    if source is None:
        return []
    if hasattr(source, 'count') and hasattr(source, 'item'):
        out = []
        try:
            for index in range(source.count):
                out.append(source.item(index))
        except Exception:
            pass
        if out:
            return out
    # deletedFaces is a BRepFaceVector: it answers to len() and indexing, not item().
    try:
        length = len(source)
    except Exception:
        return [source]
    out = []
    for index in range(length):
        try:
            out.append(source[index])
        except Exception:
            pass
    return out if out else [source]


def _faces_of(feature):
    """The faces a feature grabbed, by where they are and which body they belong to.

    Kerno can find a face from its centroid alone, so the face's name does not matter.
    OffsetFacesFeature keeps the faces it offsets in inputFaces, not in faces, the same
    way CopyPasteBody keeps its source separately.
    """
    found = []
    for attribute in ('inputFaces', 'faces', 'deletedFaces', 'inputEntities'):
        try:
            source = getattr(feature, attribute)
        except Exception:
            continue
        for face in _unwrap_faces(source):
            entry = {}
            try:
                entry['at'] = point_mm(face.centroid)
            except Exception:
                continue
            try:
                entry['normal'] = vec_mm(face.geometry.normal, 1.0)
            except Exception:
                pass
            try:
                described = _describe_body(face.body)
                if described:
                    entry['body'] = described
                    entry['bodyName'] = described.get('name', '')
            except Exception:
                pass
            found.append(entry)
    return found


def serialize_faces_feature(feature, index, kind):
    """Offset faces (a pull) or delete faces (a heal). Both are named by centroid."""
    faces = _faces_of(feature)
    if not faces:
        return unsupported(
            feature,
            index,
            '%s %s: Kerno could not read the faces it uses.'
            % (kind.capitalize(), feature.name or ''),
        )
    base = {
        'kind': 'feature',
        'type': kind,
        'id': feature_id(feature, index),
        'name': feature.name or kind.capitalize(),
        'faces': faces,
    }
    if kind == 'deleteface':
        return base
    distance = _expression_of_parameter(getattr(feature, 'distance', None))
    if distance is None:
        distance = parameter_expression(feature, ['distance', 'offset'])
    if distance is None:
        return unsupported(feature, index, 'Offset faces %s has a distance Kerno could not read.' % (feature.name or ''))
    base['distance'] = distance
    return base


def serialize_combine(feature, index):
    """Join, cut, or intersect a target body with the tool bodies."""
    target = None
    try:
        described = _describe_body(feature.targetBody)
        if described:
            target = described
    except Exception:
        target = None
    tools = []
    try:
        tools = _bodies_of(feature)
        # bodies also lists the target, so drop it from the tools.
        if target:
            tools = [
                entry
                for entry in tools
                if abs(entry['centroid'][0] - target['centroid'][0]) > 1e-6
                or abs(entry['centroid'][1] - target['centroid'][1]) > 1e-6
                or abs(entry['centroid'][2] - target['centroid'][2]) > 1e-6
            ]
    except Exception:
        tools = []
    if not tools:
        try:
            tools = [entry for entry in _bodies_of_collection(feature.toolBodies)]
        except Exception:
            tools = []
    if target is None or not tools:
        return unsupported(
            feature,
            index,
            'Combine %s: Kerno could not read its target and tool bodies.' % (feature.name or ''),
        )

    operation = 'join'
    try:
        value = feature.operation
        if value == adsk.fusion.FeatureOperations.CutFeatureOperation:
            operation = 'cut'
        elif value == adsk.fusion.FeatureOperations.IntersectFeatureOperation:
            operation = 'intersect'
    except Exception:
        pass

    keep = False
    try:
        keep = bool(feature.isKeepToolBodies)
    except Exception:
        keep = False

    return {
        'kind': 'feature',
        'type': 'combine',
        'id': feature_id(feature, index),
        'name': feature.name or 'Combine',
        'operation': operation,
        'target': target,
        'tools': tools,
        'keepTools': keep,
    }


def _bodies_of_collection(source):
    found = []
    for body in _unwrap_bodies(source):
        described = _describe_body(body)
        if described:
            found.append(described)
    return found


def _plane_from_sketch_line(sketch_line):
    """Derive a world splitting plane perpendicular to a SketchLine's parent sketch."""
    try:
        sline = None
        try:
            sline = adsk.fusion.SketchLine.cast(sketch_line)
        except Exception:
            sline = None
        if sline is None:
            sline = sketch_line
        sk = getattr(sline, 'parentSketch', None)
        fr = _frame_of(sk) if sk is not None else None
        origin = None
        end_pt = None
        wg = getattr(sline, 'worldGeometry', None)
        sp = getattr(wg, 'startPoint', None)
        ep = getattr(wg, 'endPoint', None)
        if sp is not None and ep is not None:
            origin = point_mm(sp)
            end_pt = point_mm(ep)
        elif fr is not None:
            g = getattr(sline, 'geometry', None)
            sp2 = getattr(g, 'startPoint', None)
            ep2 = getattr(g, 'endPoint', None)
            if sp2 is not None and ep2 is not None:
                o0 = fr['origin']
                xa = fr['xAxis']
                ya = fr['yAxis']
                sx, sy = mm(sp2.x), mm(sp2.y)
                ex, ey = mm(ep2.x), mm(ep2.y)
                origin = [round(o0[0] + xa[0] * sx + ya[0] * sy, 6), round(o0[1] + xa[1] * sx + ya[1] * sy, 6), round(o0[2] + xa[2] * sx + ya[2] * sy, 6)]
                end_pt = [round(o0[0] + xa[0] * ex + ya[0] * ey, 6), round(o0[1] + xa[1] * ex + ya[1] * ey, 6), round(o0[2] + xa[2] * ex + ya[2] * ey, 6)]
        if origin is None or end_pt is None:
            _log_line('plane_from_sketch_line: no geom sline=%r wg=%r sk=%r fr=%r' % (type(sline).__name__, wg, sk is not None, fr is not None))
            return None
        ld = [end_pt[0] - origin[0], end_pt[1] - origin[1], end_pt[2] - origin[2]]
        ld_len = (ld[0] * ld[0] + ld[1] * ld[1] + ld[2] * ld[2]) ** 0.5
        if ld_len <= 1e-6:
            return None
        ld = [ld[0] / ld_len, ld[1] / ld_len, ld[2] / ld_len]
        sn = fr['normal'] if (fr and fr.get('normal')) else None
        if sn is None and sk is not None:
            try:
                rp = getattr(sk, 'referencePlane', None)
                geom = getattr(rp, 'geometry', None)
                if geom is not None:
                    sn = vec_mm(geom.normal, 1.0)
            except Exception:
                sn = None
        if sn is None:
            _log_line('plane_from_sketch_line: no sketch normal sk=%r' % (sk,))
            return None
        nx = ld[1] * sn[2] - ld[2] * sn[1]
        ny = ld[2] * sn[0] - ld[0] * sn[2]
        nz = ld[0] * sn[1] - ld[1] * sn[0]
        nlen = (nx * nx + ny * ny + nz * nz) ** 0.5
        if nlen <= 1e-6:
            return None
        return {
            'origin': origin,
            'normal': [round(nx / nlen, 6), round(ny / nlen, 6), round(nz / nlen, 6)],
        }
    except Exception as err:
        _log_line('plane_from_sketch_line error: %r' % (err,))
        return None


def serialize_split(feature, index):
    """Split bodies with a face or a plane."""
    targets = []
    try:
        for body in _unwrap_bodies(feature.splitBodies):
            described = _describe_body(body)
            if described:
                targets.append(described)
    except Exception:
        targets = []
    if not targets:
        try:
            for body in _unwrap_bodies(getattr(feature, 'bodyToSplit', None)):
                described = _describe_body(body)
                if described:
                    targets.append(described)
        except Exception:
            targets = []
    if not targets:
        try:
            for body in _unwrap_bodies(feature.bodies):
                described = _describe_body(body)
                if described:
                    targets.append(described)
        except Exception:
            targets = []
    tool = None
    try:
        splitting = feature.splittingTool
        sot = str(getattr(splitting, 'objectType', '') or '')
        if 'ConstructionPlane' in sot:
            geom = getattr(splitting, 'geometry', None)
            if geom is not None:
                tool = {
                    'kind': 'plane',
                    'name': str(getattr(splitting, 'name', '') or ''),
                    'origin': point_mm(geom.origin),
                    'normal': vec_mm(geom.normal, 1.0),
                }
        if tool is None and 'SketchLine' in sot:
            pl = _plane_from_sketch_line(splitting)
            if pl is not None:
                tool = {
                    'kind': 'plane',
                    'name': str(getattr(splitting, 'name', '') or 'SketchLine'),
                    'origin': pl['origin'],
                    'normal': pl['normal'],
                }
        if tool is None:
            described = _describe_body(getattr(splitting, 'body', None))
            entry = {}
            try:
                entry['at'] = point_mm(splitting.centroid)
            except Exception:
                pass
            try:
                entry['normal'] = vec_mm(splitting.geometry.normal, 1.0)
            except Exception:
                pass
            if not (entry.get('at') and entry.get('normal')):
                try:
                    ft = _dump_face_target(splitting)
                    if ft and ft.get('at') and ft.get('normal'):
                        entry['at'] = ft['at']
                        entry['normal'] = ft['normal']
                except Exception:
                    pass
            if entry.get('at') and entry.get('normal'):
                tool = {'kind': 'face', **entry}
                if described:
                    tool['body'] = described
    except Exception:
        tool = None
    if not targets or tool is None:
        _log_line('serialize_split %s failed: targets=%d tool=%r' % (feature.name or '', len(targets), tool))
        return unsupported(feature, index, 'Split %s: Kerno could not read the bodies and the tool it uses.' % (feature.name or ''))
    return {
        'kind': 'feature',
        'type': 'splitBody',
        'id': feature_id(feature, index),
        'name': feature.name or 'Split',
        'targets': targets,
        'tool': tool,
        'extendTool': bool(getattr(feature, 'isSplittingToolExtended', True)),
    }


def serialize_mirror(feature, index):
    """Mirror bodies or faces across a planar face or construction/origin plane."""
    targets = []
    faces = []
    try:
        ents = getattr(feature, 'inputEntities', None)
        if ents is not None:
            for i in range(int(ents.count)):
                item = ents.item(i)
                if item is None:
                    continue
                ot = _safe_str(item, 'objectType')
                short_ot = ot.split('::')[-1] if '::' in ot else ot
                if 'Face' in short_ot:
                    ft = _dump_face_target(item)
                    if ft and ft.get('at'):
                        bdesc = _describe_body(getattr(item, 'body', None))
                        if bdesc:
                            ft['body'] = bdesc
                        faces.append(ft)
                else:
                    described = _describe_body(item)
                    if described:
                        targets.append(described)
    except Exception:
        pass
    if not targets:
        try:
            for body in _unwrap_bodies(getattr(feature, 'bodyToSplit', None)):
                described = _describe_body(body)
                if described:
                    targets.append(described)
        except Exception:
            targets = []
    if not targets:
        try:
            for body in _unwrap_bodies(feature.bodies):
                described = _describe_body(body)
                if described:
                    targets.append(described)
        except Exception:
            targets = []
    plane = None
    try:
        mirror_plane = feature.mirrorPlane
        entry = {}
        is_face = False
        try:
            entry['at'] = point_mm(mirror_plane.centroid)
            is_face = True
        except Exception:
            pass
        if not entry.get('at'):
            try:
                geom = getattr(mirror_plane, 'geometry', None)
                if geom is not None and getattr(geom, 'origin', None) is not None:
                    entry['at'] = point_mm(geom.origin)
            except Exception:
                pass
        try:
            entry['normal'] = vec_mm(mirror_plane.geometry.normal, 1.0)
        except Exception:
            pass
        if entry.get('at') and entry.get('normal'):
            plane = {'kind': 'face' if is_face else 'plane', **entry}
            if is_face:
                described = _describe_body(getattr(mirror_plane, 'body', None))
                if described:
                    plane['body'] = described
            else:
                pname = _safe_str(mirror_plane, 'name')
                if pname:
                    plane['name'] = pname
    except Exception:
        plane = None
    if (not targets and not faces) or plane is None:
        return unsupported(feature, index, 'Mirror %s: Kerno could not read the bodies/faces and the plane it uses.' % (feature.name or ''))
    out = {
        'kind': 'feature',
        'type': 'mirror',
        'id': feature_id(feature, index),
        'name': feature.name or 'Mirror',
        'targets': targets,
        'plane': plane,
        'operation': 'join' if _safe_bool(feature, 'isCombine', False) else 'newBody',
    }
    if faces:
        out['faces'] = faces
    return out


def serialize_move(feature, index):
    """Move bodies or faces by Fusion's own matrix, as Kerno's translate plus XYZ rotation."""
    import math

    targets = _bodies_of(feature)
    faces = _faces_of(feature) if not targets else []

    if not targets and not faces:
        return unsupported(feature, index, 'Move %s: Kerno could not read the bodies or faces it moves.' % (feature.name or ''))

    values = []
    try:
        values = list(feature.transform.asArray())
    except Exception:
        values = []
    if len(values) < 12:
        return unsupported(feature, index, 'Move %s has a transform Kerno could not read.' % (feature.name or ''))

    tx, ty, tz = mm(values[3]), mm(values[7]), mm(values[11])
    r00, r01, r02 = values[0], values[1], values[2]
    r10, r11, r12 = values[4], values[5], values[6]
    r20, r21, r22 = values[8], values[9], values[10]

    # Kerno rotates about X, then Y, then Z, so this is R = Rz * Ry * Rx.
    sy = max(-1.0, min(1.0, -r20))
    ry = math.asin(sy)
    if abs(sy) < 0.999999:
        rx = math.atan2(r21, r22)
        rz = math.atan2(r10, r00)
    else:
        rx = math.atan2(-r12, r11)
        rz = 0.0

    step = {
        'kind': 'feature',
        'type': 'moveface' if faces and not targets else 'move',
        'id': feature_id(feature, index),
        'name': feature.name or 'Move',
        'targets': targets,
        'translation': [tx, ty, tz],
        'rotation': [math.degrees(rx), math.degrees(ry), math.degrees(rz)],
    }
    if faces:
        step['faces'] = faces
    straight = all(abs(value) < 1e-9 for value in step['rotation'])
    if not straight:
        step['note'] = 'Rotation taken from the Fusion transform about the world origin.'
    return step


def _world_path_segment(entity):
    """Convert a Fusion PathEntity.entity (BRepEdge or SketchCurve) to a 3D world-space segment."""
    geom = None
    try:
        geom = getattr(entity, 'worldGeometry', None)
    except Exception:
        geom = None
    if geom is None:
        try:
            geom = getattr(entity, 'geometry', None)
        except Exception:
            geom = None
    if geom is None:
        return None
    line = adsk.core.Line3D.cast(geom)
    if line is not None:
        return {'kind': 'line', 'a': point_mm(line.startPoint), 'b': point_mm(line.endPoint)}
    arc = adsk.core.Arc3D.cast(geom)
    if arc is not None:
        try:
            ev = arc.evaluator
            ok, sp, ep = ev.getParameterExtents()
            if ok:
                mid = ev.getPointAtParameter(sp + (ep - sp) * 0.5)[1]
                return {'kind': 'arc', 'a': point_mm(arc.startPoint), 'mid': point_mm(mid), 'b': point_mm(arc.endPoint)}
        except Exception:
            pass
    circle = adsk.core.Circle3D.cast(geom)
    if circle is not None:
        return {
            'kind': 'circle',
            'center': point_mm(circle.center),
            'normal': vec_mm(circle.normal, 1.0),
            'radius': mm(circle.radius),
        }
    try:
        ev = geom.evaluator
        ok, sp, ep = ev.getParameterExtents()
        if ok:
            pts = []
            steps = 12
            for si in range(steps + 1):
                t = sp + (ep - sp) * (si / float(steps))
                ok_p, p = ev.getPointAtParameter(t)
                if ok_p:
                    pts.append(point_mm(p))
            if len(pts) >= 2:
                return {'kind': 'polyline', 'points': pts}
    except Exception:
        pass
    return None


def serialize_sweep(feature, index, curves_for_sketch):
    """Export a Fusion SweepFeature (sketch profile + 3D path segments + operation)."""
    raw_profile = None
    try:
        raw_profile = feature.profile
    except Exception:
        raw_profile = None
    profile_list = []
    if raw_profile is not None:
        single = adsk.fusion.Profile.cast(raw_profile)
        if single is not None:
            profile_list.append(single)
        else:
            try:
                for pi in range(int(raw_profile.count)):
                    p = adsk.fusion.Profile.cast(raw_profile.item(pi))
                    if p is not None:
                        profile_list.append(p)
            except Exception:
                pass
    if not profile_list:
        return unsupported(feature, index, 'Sweep %s: Kerno could not read its profile.' % (feature.name or ''))

    sketch = None
    try:
        sketch = profile_list[0].parentSketch
    except Exception:
        sketch = None
    if sketch is None or sketch.name not in curves_for_sketch:
        return unsupported(feature, index, 'Sweep %s: profile sketch could not be matched.' % (feature.name or ''))
    sketch_name = sketch.name
    curves = curves_for_sketch[sketch_name]
    profiles = []
    for prof in profile_list:
        matched = profile_curves(prof, curves)
        entry = {'curves': matched}
        try:
            area = prof.areaProperties().area
            entry['area'] = round(area * 100.0, 3)
        except Exception:
            pass
        profiles.append(entry)

    segments = []
    try:
        path = feature.path
        if path is not None:
            for pi in range(int(path.count)):
                pe = path.item(pi)
                seg = None
                ent = getattr(pe, 'entity', None)
                if ent is not None:
                    # Prefer BRepEdge.startVertex/endVertex for exact world-space straight lines
                    # (PathEntity.curve can return an unplaced 1cm line at the origin).
                    try:
                        sv = getattr(ent, 'startVertex', None)
                        ev_v = getattr(ent, 'endVertex', None)
                        g = getattr(ent, 'geometry', None)
                        if sv is not None and ev_v is not None and adsk.core.Line3D.cast(g) is not None:
                            seg = {'kind': 'line', 'a': point_mm(sv.geometry), 'b': point_mm(ev_v.geometry)}
                    except Exception:
                        pass
                    if seg is None:
                        seg = _world_path_segment(ent)
                if seg is None:
                    curve = getattr(pe, 'curve', None)
                    if curve is not None:
                        seg = _world_path_segment(type('_Wrap', (), {'geometry': curve})())
                if seg is not None:
                    segments.append(seg)
    except Exception:
        segments = []
    if not segments:
        return unsupported(feature, index, 'Sweep %s: Kerno could not read its path.' % (feature.name or ''))

    operation = 'new'
    try:
        fop = feature.operation
        if fop == adsk.fusion.FeatureOperations.JoinFeatureOperation:
            operation = 'join'
        elif fop == adsk.fusion.FeatureOperations.CutFeatureOperation:
            operation = 'cut'
        elif fop == adsk.fusion.FeatureOperations.IntersectFeatureOperation:
            operation = 'intersect'
    except Exception:
        pass

    step = {
        'kind': 'feature',
        'type': 'sweep',
        'id': feature_id(feature, index),
        'name': feature.name or 'Sweep',
        'sketchStepId': 'sketch:%s' % sketch_name,
        'sketchName': sketch_name,
        'profiles': profiles,
        'segments': segments,
        'operation': operation,
    }
    if operation in ('join', 'cut', 'intersect'):
        participants = _bodies_of(feature)
        if participants:
            step['targets'] = participants
    return step


def _direction_vec_of(entity):
    """Extract a unit 3D direction vector from a Fusion axis/line/edge/face/plane entity."""
    if entity is None:
        return None
    geom = None
    try:
        geom = getattr(entity, 'worldGeometry', None)
    except Exception:
        geom = None
    if geom is None:
        try:
            geom = getattr(entity, 'geometry', None)
        except Exception:
            geom = None
    if geom is not None:
        for attr in ('direction', 'normal'):
            try:
                v = getattr(geom, attr, None)
                if v is not None:
                    n = (v.x * v.x + v.y * v.y + v.z * v.z) ** 0.5
                    if n > 1e-9:
                        return [round(v.x / n, 6), round(v.y / n, 6), round(v.z / n, 6)]
            except Exception:
                pass
        try:
            sp = getattr(geom, 'startPoint', None)
            ep = getattr(geom, 'endPoint', None)
            if sp is not None and ep is not None:
                dx, dy, dz = ep.x - sp.x, ep.y - sp.y, ep.z - sp.z
                n = (dx * dx + dy * dy + dz * dz) ** 0.5
                if n > 1e-9:
                    return [round(dx / n, 6), round(dy / n, 6), round(dz / n, 6)]
        except Exception:
            pass
    return None


def serialize_pattern_rect(feature, index):
    """Export a Fusion RectangularPatternFeature (body targets, 1 or 2 directions, counts & distances)."""
    targets = []
    try:
        ents = feature.inputEntities
        if ents is not None:
            for i in range(int(ents.count)):
                item = ents.item(i)
                described = _describe_body(item)
                if described:
                    targets.append(described)
    except Exception:
        pass
    if not targets:
        targets = _bodies_of(feature)
    if not targets:
        return unsupported(feature, index, 'Pattern %s: Kerno could not read the bodies it patterns.' % (feature.name or ''))

    dir1 = _direction_vec_of(getattr(feature, 'directionOneEntity', None))
    dir2 = _direction_vec_of(getattr(feature, 'directionTwoEntity', None))
    if dir1 is None:
        return unsupported(feature, index, 'Pattern %s: Kerno could not read its direction.' % (feature.name or ''))

    count1 = _expression_of_parameter(getattr(feature, 'quantityOne', None)) or '1'
    dist1 = _expression_of_parameter(getattr(feature, 'distanceOne', None)) or '0 mm'
    count2 = _expression_of_parameter(getattr(feature, 'quantityTwo', None)) or '1'
    dist2 = _expression_of_parameter(getattr(feature, 'distanceTwo', None)) or '0 mm'

    spacing_type = 'extent'
    try:
        dt = getattr(feature, 'patternDistanceType', None)
        if dt is None:
            dt = getattr(feature, 'distanceType', None)
        if dt == adsk.fusion.PatternDistanceType.SpacingPatternDistanceType:
            spacing_type = 'spacing'
    except Exception:
        pass

    sym1 = False
    sym2 = False
    try:
        sym1 = bool(feature.isSymmetricInDirectionOne)
    except Exception:
        pass
    try:
        sym2 = bool(feature.isSymmetricInDirectionTwo)
    except Exception:
        pass

    step = {
        'kind': 'feature',
        'type': 'patternRect',
        'id': feature_id(feature, index),
        'name': feature.name or 'Rectangular Pattern',
        'targets': targets,
        'dir1': dir1,
        'count1': count1,
        'distance1': dist1,
        'spacingType': spacing_type,
        'symmetric1': sym1,
    }
    if dir2 is not None:
        step['dir2'] = dir2
        step['count2'] = count2
        step['distance2'] = dist2
        step['symmetric2'] = sym2
    return step


def build_manifest(document, progress_cb=None):
    app = adsk.core.Application.get()
    design = adsk.fusion.Design.cast(document.products.itemByProductType('DesignProductType'))
    if design is None:
        raise RuntimeError('%s is not a Fusion design.' % (document.name or 'That document'))

    root = design.rootComponent
    warnings = []
    steps = []
    original_marker = None
    try:
        original_marker = design.timeline.markerPosition
        if design.timeline.markerPosition < design.timeline.count:
            design.timeline.markerPosition = design.timeline.count
    except Exception:
        original_marker = None

    # Expand any collapsed timeline groups so rollTo(True) works on features inside groups
    # (otherwise Fusion throws "Didn't roll editing feature back" for fillets, sweeps, etc.).
    collapsed_groups = []
    try:
        tg = design.timeline.timelineGroups
        for gi in range(int(tg.count)):
            grp = tg.item(gi)
            try:
                if grp.isCollapsed:
                    grp.isCollapsed = False
                    collapsed_groups.append(grp)
            except Exception:
                pass
    except Exception:
        pass

    parameters = []
    try:
        user_params = design.userParameters
        for index in range(user_params.count):
            param = user_params.item(index)
            parameters.append(
                {
                    'name': param.name,
                    'expression': param.expression,
                    'unit': param.unit or '',
                    **({'comment': param.comment} if getattr(param, 'comment', '') else {}),
                }
            )
    except Exception:
        warnings.append('User parameters could not be read.')

    curves_for_sketch = {}
    sketches = []
    try:
        collection = root.sketches
        for index in range(collection.count):
            sketches.append(collection.item(index))
    except Exception:
        warnings.append('The sketches could not be read from this design.')

    # Every sketch is read first, whatever order Fusion lists them in, because an
    # extrude needs its profile to be in this map.
    sketch_info = {}
    for sketch in sketches:
        try:
            curves, found, dropped = serialize_sketch(sketch)
        except Exception:
            curves, found, dropped = [], {}, ['the sketch']
        try:
            texts = serialize_sketch_texts(sketch)
        except Exception:
            texts = []
        try:
            sketch_constraints, sketch_dimensions = serialize_sketch_constraints_and_dimensions(sketch)
        except Exception:
            sketch_constraints, sketch_dimensions = [], []
        if texts:
            found['texts'] = len(texts)
        curves_for_sketch[sketch.name] = curves
        reason = ''
        if dropped:
            total = len(curves) + len(dropped)
            reason = 'Sketch %s: %d of %d curves came across (%s could not be read).' % (
                sketch.name,
                len(curves),
                total,
                ', '.join(sorted(set(dropped))),
            )
        elif not curves and not texts:
            reason = 'Sketch %s has no lines, arcs, or circles.' % sketch.name
        if reason:
            warnings.append(reason)
        sketch_info[sketch.name] = {
            'curves': curves,
            'texts': texts,
            'constraints': sketch_constraints,
            'dimensions': sketch_dimensions,
            'reason': reason,
            'found': {key: value for key, value in (found or {}).items() if value},
        }

    # Sketches are NOT in Component.features. Merge both collections by timeline index
    # so the steps replay in the order the timeline shows them.
    entries = [(_timeline_index(sketch, -1), 0, sketch) for sketch in sketches]
    features = root.features
    for index in range(features.count):
        feature = features.item(index)
        entries.append((_timeline_index(feature, index), 1, feature))
    entries.sort(key=lambda item: (item[0], item[1]))

    total_entries = len(entries)
    for entry_i, (order, rank, item) in enumerate(entries):
        if progress_cb is not None and total_entries > 0 and (entry_i == 0 or (entry_i + 1) % 20 == 0 or entry_i + 1 == total_entries):
            try:
                pct = 72 + int(13 * (entry_i + 1) / max(1, total_entries))
                progress_cb(pct, 'Walking timeline (%d / %d)…' % (entry_i + 1, total_entries))
            except Exception:
                pass
            try:
                adsk.doEvents()
            except Exception:
                pass
        if rank == 0:
            sketch = item
            info = sketch_info.get(sketch.name) or {'curves': [], 'reason': 'the sketch could not be read', 'found': {}}
            step = {
                'kind': 'sketch',
                'id': 'sketch:%s' % sketch.name,
                'name': sketch.name,
                'frame': _frame_of(sketch),
                'curves': info['curves'],
                'found': info.get('found') or {},
            }
            if info.get('texts'):
                step['texts'] = info['texts']
            if info.get('constraints'):
                step['constraints'] = info['constraints']
            if info.get('dimensions'):
                step['dimensions'] = info['dimensions']
            # A sketch that lost a curve is reported, never half-drawn.
            if info.get('reason'):
                step['reason'] = info['reason']
            steps.append(step)
            continue

        feature = item
        try:
            suppressed = bool(feature.isSuppressed)
        except Exception:
            suppressed = False
        if suppressed:
            warnings.append('%s is suppressed in Fusion and was left out.' % (feature.name or 'A feature'))
            continue

        # A SketchFeature in this collection would double up the sketch pass above.
        is_sketch_feature = False
        try:
            is_sketch_feature = adsk.fusion.SketchFeature.cast(feature) is not None
        except Exception:
            is_sketch_feature = False
        if is_sketch_feature:
            continue

        # Fusion only exposes a feature's own selections when the timeline sits on it.
        _roll_to(design, feature)

        kind = short_type(feature)
        if kind == 'extrude':
            steps.append(serialize_extrude(feature, order, curves_for_sketch))
        elif kind == 'revolve':
            steps.append(serialize_revolve(feature, order, curves_for_sketch))
        elif kind == 'loft':
            steps.append(serialize_loft(feature, order, curves_for_sketch))
        elif kind == 'scale':
            steps.append(serialize_scale(design, feature, order))
        elif kind == 'fillet':
            steps.append(serialize_edges_feature(feature, order, 'fillet'))
        elif kind == 'chamfer':
            steps.append(serialize_edges_feature(feature, order, 'chamfer'))
        elif kind == 'move':
            steps.append(serialize_move(feature, order))
        elif kind == 'copypastebody':
            steps.append(serialize_bodies_feature(feature, order, 'copy'))
        elif kind == 'remove':
            steps.append(serialize_bodies_feature(feature, order, 'remove'))
        elif kind == 'offsetfaces':
            steps.append(serialize_faces_feature(feature, order, 'offsetfaces'))
        elif kind == 'deleteface':
            steps.append(serialize_faces_feature(feature, order, 'deleteface'))
        elif kind == 'splitBody':
            steps.append(serialize_split(feature, order))
        elif kind == 'mirror':
            steps.append(serialize_mirror(feature, order))
        elif kind == 'combine':
            steps.append(serialize_combine(feature, order))
        elif kind == 'sweep':
            steps.append(serialize_sweep(feature, order, curves_for_sketch))
        elif kind == 'patternRect':
            steps.append(serialize_pattern_rect(feature, order))
        elif kind == 'feature' and (feature.name or '').lower().startswith('moveface'):
            steps.append(serialize_moveface_by_diff(design, feature, order))
        else:
            steps.append(unsupported(feature, order))

    expected = len(entries)
    if len(steps) < expected:
        warnings.append('%d timeline step(s) were left out.' % (expected - len(steps)))

    # Put his timeline and any collapsed groups back where he left them.
    try:
        if original_marker is not None:
            design.timeline.markerPosition = original_marker
    except Exception:
        pass
    for grp in collapsed_groups:
        try:
            grp.isCollapsed = True
        except Exception:
            pass

    return {
        'version': 1,
        'source': {
            'app': 'fusion',
            'designId': _design_id(document),
            'designName': document.name or 'Fusion design',
            'exportedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            'units': 'mm',
        },
        'parameters': parameters,
        'steps': steps,
        'warnings': warnings,
    }


def _roll_to(design, feature):
    """Put the timeline just before this feature so its own inputs can be read (including inside groups)."""
    try:
        tlo = feature.timelineObject
        if tlo is not None:
            tlo.rollTo(True)
            return
    except Exception:
        pass
    try:
        index = feature.timelineObject.index
        timeline = design.timeline
        if timeline.markerPosition != index:
            timeline.markerPosition = index
    except Exception:
        pass


def _snapshot_solid_faces(design):
    """Snapshot every solid body and its faces in mm at the current timeline position."""
    snaps = {}
    try:
        comps = [design.rootComponent]
        try:
            for c in design.allComponents:
                if c != design.rootComponent:
                    comps.append(c)
        except Exception:
            pass
    except Exception:
        return snaps

    for comp in comps:
        cname = getattr(comp, 'name', '') or ''
        try:
            bodies = list(comp.bRepBodies)
        except Exception:
            continue
        for body in bodies:
            try:
                if not getattr(body, 'isSolid', True):
                    continue
                bname = getattr(body, 'name', '') or ''
                desc = _describe_body(body)
                if not desc:
                    continue
                vol = 0.0
                com = [0.0, 0.0, 0.0]
                try:
                    pp = body.physicalProperties
                    vol = float(pp.volume) * 1000.0
                    com = point_mm(pp.centerOfMass)
                except Exception:
                    pass
                faces = []
                for f in body.faces:
                    try:
                        at = point_mm(f.centroid)
                        bb_obj = f.boundingBox
                        bb = [
                            mm(bb_obj.minPoint.x),
                            mm(bb_obj.minPoint.y),
                            mm(bb_obj.minPoint.z),
                            mm(bb_obj.maxPoint.x),
                            mm(bb_obj.maxPoint.y),
                            mm(bb_obj.maxPoint.z),
                        ]
                        area = float(f.area) * 100.0
                        geom = f.geometry
                        stype = int(getattr(geom, 'surfaceType', -1))
                        normal = None
                        try:
                            normal = vec_mm(geom.normal, 1.0)
                        except Exception:
                            normal = None
                        faces.append({
                            'at': at,
                            'normal': normal,
                            'stype': stype,
                            'area': area,
                            'bb': bb,
                            'body': desc,
                        })
                    except Exception:
                        continue
                key = (cname, bname)
                if key in snaps:
                    key = (cname, '%s#%d' % (bname, len(snaps)))
                snaps[key] = {
                    'body': desc,
                    'vol': vol,
                    'com': com,
                    'faces': faces,
                }
            except Exception:
                continue
    return snaps


def serialize_moveface_by_diff(design, feature, index):
    """
    Fusion's Python API exposes MoveFace only as a blank generic Feature with no properties.
    Reconstruct the moved faces and translation vector by diffing solid faces right before
    vs. right after this timeline step.
    """
    import math
    before_snaps = _snapshot_solid_faces(design)
    try:
        tlo = feature.timelineObject
        if tlo is not None:
            tlo.rollTo(False)
    except Exception:
        return unsupported(feature, index, 'MoveFace %s: could not roll timeline past feature.' % (feature.name or ''))
    after_snaps = _snapshot_solid_faces(design)

    def _dist3(a, b):
        return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)

    def _dot3(a, b):
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

    rigid_pairs = []
    planar_shift_pairs = []

    for key, bsnap in before_snaps.items():
        asnap = after_snaps.get(key)
        if asnap is None:
            continue
        # Skip bodies whose physical properties and face count did not change.
        if (
            abs(bsnap['vol'] - asnap['vol']) < 1e-3
            and _dist3(bsnap['com'], asnap['com']) < 1e-4
            and len(bsnap['faces']) == len(asnap['faces'])
            and all(abs(bsnap['body']['bbox'][k] - asnap['body']['bbox'][k]) < 1e-4 for k in range(6))
        ):
            continue

        bfaces = bsnap['faces']
        afaces = asnap['faces']
        used_a = set()
        rem_b = []
        for fb in bfaces:
            matched_idx = None
            for j, fa in enumerate(afaces):
                if j in used_a or fa['stype'] != fb['stype']:
                    continue
                if abs(fa['area'] - fb['area']) > max(0.02, fb['area'] * 0.002):
                    continue
                if _dist3(fa['at'], fb['at']) > 0.02:
                    continue
                if any(abs(fa['bb'][k] - fb['bb'][k]) > 0.02 for k in range(6)):
                    continue
                if fb['normal'] is not None and fa['normal'] is not None and _dot3(fb['normal'], fa['normal']) < 0.999:
                    continue
                matched_idx = j
                break
            if matched_idx is not None:
                used_a.add(matched_idx)
            else:
                rem_b.append(fb)
        rem_a = [afaces[j] for j in range(len(afaces)) if j not in used_a]

        for bi, fb in enumerate(rem_b):
            for ai, fa in enumerate(rem_a):
                if fa['stype'] != fb['stype']:
                    continue
                if fb['normal'] is not None and fa['normal'] is not None and _dot3(fb['normal'], fa['normal']) < 0.999:
                    continue
                d_min = [fa['bb'][k] - fb['bb'][k] for k in range(3)]
                d_max = [fa['bb'][k + 3] - fb['bb'][k + 3] for k in range(3)]
                d_at = [fa['at'][k] - fb['at'][k] for k in range(3)]
                mag = math.sqrt(d_at[0] ** 2 + d_at[1] ** 2 + d_at[2] ** 2)
                if mag < 0.05:
                    continue
                same_area = abs(fa['area'] - fb['area']) <= max(0.05, fb['area'] * 0.01)
                rigid = (
                    same_area
                    and all(abs(d_min[k] - d_max[k]) < 0.05 for k in range(3))
                    and all(abs(d_at[k] - d_min[k]) < 0.05 for k in range(3))
                )
                if rigid:
                    rigid_pairs.append((key, bi, ai, fb, d_at))
                elif fb['normal'] is not None and fa['normal'] is not None:
                    # Planar face shifted along its normal while growing/shrinking along slanted walls.
                    dn = _dot3(d_at, fb['normal'])
                    if abs(dn) > 0.05:
                        delta = [fb['normal'][k] * dn for k in range(3)]
                        planar_shift_pairs.append((key, bi, ai, fb, delta))

    def _pick_dominant_cluster(pairs):
        if not pairs:
            return None, []
        clusters = {}
        for item in pairs:
            d = item[4]
            q = (round(d[0] / 0.05), round(d[1] / 0.05), round(d[2] / 0.05))
            clusters.setdefault(q, []).append(item)
        best_items = None
        best_score = (-1, -1.0)
        for items in clusters.values():
            # Deduplicate by (body_key, bi) and (body_key, ai)
            seen_b = set()
            seen_a = set()
            dedup = []
            for it in items:
                bk = (it[0], it[1])
                ak = (it[0], it[2])
                if bk in seen_b or ak in seen_a:
                    continue
                seen_b.add(bk)
                seen_a.add(ak)
                dedup.append(it)
            total_area = sum(it[3]['area'] for it in dedup)
            score = (len(dedup), total_area)
            if score > best_score:
                best_score = score
                best_items = dedup
        if not best_items:
            return None, []
        n = float(len(best_items))
        tx = sum(it[4][0] for it in best_items) / n
        ty = sum(it[4][1] for it in best_items) / n
        tz = sum(it[4][2] for it in best_items) / n
        # Snap near-zero components cleanly
        tx = 0.0 if abs(tx) < 1e-4 else round(tx, 6)
        ty = 0.0 if abs(ty) < 1e-4 else round(ty, 6)
        tz = 0.0 if abs(tz) < 1e-4 else round(tz, 6)
        return [tx, ty, tz], [it[3] for it in best_items]

    translation, moved_faces = _pick_dominant_cluster(rigid_pairs + planar_shift_pairs)
    if not moved_faces or not translation:
        return unsupported(
            feature,
            index,
            'MoveFace %s: could not infer moved faces from before/after geometry.' % (feature.name or ''),
        )

    face_entries = []
    for fb in moved_faces:
        entry = {
            'at': fb['at'],
            'body': fb['body'],
            'bodyName': fb['body'].get('name', ''),
        }
        if fb['normal'] is not None:
            entry['normal'] = fb['normal']
        face_entries.append(entry)

    return {
        'kind': 'feature',
        'type': 'moveface',
        'id': feature_id(feature, index),
        'name': feature.name or 'MoveFace',
        'targets': [],
        'faces': face_entries,
        'translation': translation,
        'rotation': [0.0, 0.0, 0.0],
    }


# --- complete design dump ("export once, never go back") ------------------
# v2: full timeline + replayManifest
# v3: MirrorFeature BRepFace targets (at/normal/body) for native Face Mirror
# v4: MoveFace before/after face-diff reconstruction
DUMP_VERSION = 4


def _safe_str(obj, attr, default=''):
    try:
        val = getattr(obj, attr, None)
        return str(val) if val is not None else default
    except Exception:
        return default


def _safe_bool(obj, attr, default=False):
    try:
        val = getattr(obj, attr, None)
        return bool(val) if val is not None else default
    except Exception:
        return default


def _safe_float(obj, attr, default=None):
    try:
        val = getattr(obj, attr, None)
        return float(val) if val is not None else default
    except Exception:
        return default


def _safe_param_dict(param):
    if param is None:
        return None
    out = {}
    name = _safe_str(param, 'name')
    if name:
        out['name'] = name
    expr = _safe_str(param, 'expression')
    if expr:
        out['expression'] = expr
    unit = _safe_str(param, 'unit')
    if unit:
        out['unit'] = unit
    val = _safe_float(param, 'value')
    if val is not None:
        # Fusion internal length is cm; store raw value + converted mm/deg hint where unambiguous.
        out['value'] = round(val, 8)
        if unit in ('mm', 'cm', 'm', 'in', 'ft'):
            out['valueMm'] = mm(val)
        elif unit in ('deg', 'rad'):
            out['valueDeg'] = round(math.degrees(val), 6)
    comment = _safe_str(param, 'comment')
    if comment:
        out['comment'] = comment
    role = _safe_str(param, 'role')
    if role:
        out['role'] = role
    try:
        cb = getattr(param, 'createdBy', None)
        cb_name = _safe_str(cb, 'name')
        if cb_name:
            out['createdBy'] = cb_name
    except Exception:
        pass
    if hasattr(param, 'isFavorite'):
        out['isFavorite'] = _safe_bool(param, 'isFavorite')
    return out


def _dump_model_params_of(obj):
    out = []
    try:
        params = getattr(obj, 'modelParameters', None)
        if params is None:
            return out
        for i in range(int(params.count)):
            try:
                d = _safe_param_dict(params.item(i))
                if d:
                    out.append(d)
            except Exception:
                continue
    except Exception:
        pass
    return out


def _dump_matrix_mm(mat):
    """4x4 transform matrix with translation column converted from cm to mm."""
    try:
        vals = [float(v) for v in list(mat.asArray())]
        if len(vals) != 16:
            return None
        vals[3] = mm(vals[3])
        vals[7] = mm(vals[7])
        vals[11] = mm(vals[11])
        return [round(v, 6) for v in vals]
    except Exception:
        return None


def _dump_bbox_mm(bb):
    if bb is None:
        return None
    try:
        mn = bb.minPoint
        mx = bb.maxPoint
        return [mm(mn.x), mm(mn.y), mm(mn.z), mm(mx.x), mm(mx.y), mm(mx.z)]
    except Exception:
        return None


def _dump_body_summary(body):
    out = {'name': _safe_str(body, 'name', 'Body')}
    out['isSolid'] = _safe_bool(body, 'isSolid', True)
    out['isVisible'] = _safe_bool(body, 'isVisible', True)
    try:
        bb = _dump_bbox_mm(body.boundingBox)
        if bb:
            out['bbox'] = bb
            out['centroid'] = [
                round((bb[0] + bb[3]) * 0.5, 6),
                round((bb[1] + bb[4]) * 0.5, 6),
                round((bb[2] + bb[5]) * 0.5, 6),
            ]
    except Exception:
        pass
    try:
        props = body.physicalProperties
        if props is not None:
            out['volumeMm3'] = round(float(props.volume) * 1000.0, 4)
            out['areaMm2'] = round(float(props.area) * 100.0, 4)
            com = getattr(props, 'centerOfMass', None)
            if com is not None:
                out['centerOfMass'] = point_mm(com)
    except Exception:
        pass
    try:
        out['faceCount'] = int(body.faces.count)
    except Exception:
        pass
    try:
        out['edgeCount'] = int(body.edges.count)
    except Exception:
        pass
    try:
        app_obj = getattr(body, 'appearance', None)
        if app_obj is not None:
            out['appearance'] = _safe_str(app_obj, 'name')
    except Exception:
        pass
    try:
        mat_obj = getattr(body, 'material', None)
        if mat_obj is not None:
            out['material'] = _safe_str(mat_obj, 'name')
    except Exception:
        pass
    return out


def _dump_edge_target(edge):
    out = {}
    try:
        ev = edge.geometry.evaluator
        ok, sp, ep = ev.getParameterExtents()
        if ok:
            ok_s, p_s = ev.getPointAtParameter(sp)
            ok_m, p_m = ev.getPointAtParameter((sp + ep) * 0.5)
            ok_e, p_e = ev.getPointAtParameter(ep)
            if ok_m and p_m is not None:
                out['midpoint'] = point_mm(p_m)
            if ok_s and p_s is not None:
                out['start'] = point_mm(p_s)
            if ok_e and p_e is not None:
                out['end'] = point_mm(p_e)
            ok_l, length_cm = ev.getLengthAtParameter(sp, ep)
            if ok_l:
                out['length'] = mm(length_cm)
    except Exception:
        try:
            pt = edge.pointOnEdge
            if pt is not None:
                out['midpoint'] = point_mm(pt)
        except Exception:
            pass
    try:
        out['curveType'] = str(getattr(edge.geometry, 'objectType', '')).rsplit('::', 1)[-1]
    except Exception:
        pass
    try:
        b = getattr(edge, 'body', None)
        if b is not None:
            out['bodyName'] = _safe_str(b, 'name')
    except Exception:
        pass
    return out if out else None


def _edge_face_targets(edge):
    """The two faces of an edge in Fusion's own order.

    A two-distance chamfer measures distance one on the first of these (or the second
    when the edge set is flipped); Kerno needs that face to orient its own chamfer.
    """
    out = []
    try:
        faces = getattr(edge, 'faces', None)
        if faces is not None:
            for i in range(int(faces.count)):
                target = _dump_face_target(faces.item(i))
                if target:
                    out.append(target)
    except Exception:
        pass
    return out


def _dump_face_target(face):
    out = {}
    try:
        pt = face.pointOnFace
        if pt is not None:
            out['at'] = point_mm(pt)
            try:
                ok, normal = face.evaluator.getNormalAtPoint(pt)
                if ok and normal is not None:
                    out['normal'] = vec_mm(normal)
            except Exception:
                pass
    except Exception:
        pass
    try:
        out['surfaceType'] = str(getattr(face.geometry, 'objectType', '')).rsplit('::', 1)[-1]
    except Exception:
        pass
    try:
        out['areaMm2'] = round(float(face.area) * 100.0, 4)
    except Exception:
        pass
    try:
        b = getattr(face, 'body', None)
        if b is not None:
            out['bodyName'] = _safe_str(b, 'name')
    except Exception:
        pass
    return out if out else None


def _dump_plane_ref(plane_obj):
    if plane_obj is None:
        return None
    otype = str(getattr(plane_obj, 'objectType', '')).rsplit('::', 1)[-1]
    name = _safe_str(plane_obj, 'name')
    if 'ConstructionPlane' in otype:
        out = {'kind': 'constructionPlane', 'name': name}
        try:
            geom = plane_obj.geometry
            out['origin'] = point_mm(geom.origin)
            out['normal'] = vec_mm(geom.normal)
        except Exception:
            pass
        return out
    if 'BRepFace' in otype:
        ft = _dump_face_target(plane_obj) or {}
        ft['kind'] = 'face'
        return ft
    if 'SketchLine' in otype:
        pl = _plane_from_sketch_line(plane_obj)
        if pl is not None:
            return {'kind': 'plane', 'name': name or 'SketchLine', 'objectType': otype, **pl}
    return {'kind': 'origin' if name in ('XY', 'XZ', 'YZ') else 'unknown', 'name': name, 'objectType': otype}


def _sample_curve_2d(curve, steps=16):
    pts = []
    try:
        ev = curve.geometry.evaluator
        ok, sp, ep = ev.getParameterExtents()
        if not ok:
            return pts
        for i in range(steps + 1):
            t = sp + (ep - sp) * (float(i) / float(steps))
            res = ev.getPointAtParameter(t)
            if isinstance(res, (tuple, list)) and len(res) >= 2 and res[0] and res[1] is not None:
                pts.append(_point2(res[1]))
    except Exception:
        pass
    return pts


def _dump_nurbs_2d(geom):
    out = {}
    try:
        out['degree'] = int(geom.degree)
        out['isClosed'] = bool(getattr(geom, 'isClosed', False))
        out['isPeriodic'] = bool(getattr(geom, 'isPeriodic', False))
        cps = []
        raw_cps = getattr(geom, 'controlPoints', None) or []
        for cp in raw_cps:
            cps.append(_point2(cp))
        out['controlPoints'] = cps
        knots = getattr(geom, 'knots', None)
        if knots is not None:
            out['knots'] = [round(float(k), 6) for k in list(knots)]
        weights = getattr(geom, 'weights', None)
        if weights is not None:
            out['weights'] = [round(float(w), 6) for w in list(weights)]
    except Exception:
        pass
    return out


def _dump_sketch_curve(entity, index):
    """Extract ANY Fusion sketch curve type with complete geometric fidelity."""
    otype = str(getattr(entity, 'objectType', '')).rsplit('::', 1)[-1]
    base = {
        'index': index,
        'objectType': otype,
        'construction': _safe_bool(entity, 'isConstruction', False),
        'isReference': _safe_bool(entity, 'isReference', False),
        'isFixed': _safe_bool(entity, 'isFixed', False),
        'isVisible': _safe_bool(entity, 'isVisible', True),
    }
    tok = _safe_str(entity, 'entityToken')
    if tok:
        base['entityToken'] = tok

    # Standard line / arc / circle reuse our tested geometry extractor + extra fields.
    if otype.endswith('SketchLine') or _is_type(entity, 'SketchLine'):
        g = entity_geometry(entity)
        if g:
            return {**base, **g}
    if otype.endswith('SketchArc') or _is_type(entity, 'SketchArc'):
        g = entity_geometry(entity)
        if g:
            try:
                geom = entity.geometry
                g['center'] = _point2(geom.center)
                g['radius'] = mm(geom.radius)
                g['startAngleDeg'] = round(math.degrees(float(geom.startAngle)), 6)
                g['endAngleDeg'] = round(math.degrees(float(geom.endAngle)), 6)
            except Exception:
                pass
            return {**base, **g}
    if otype.endswith('SketchCircle') or _is_type(entity, 'SketchCircle'):
        g = entity_geometry(entity)
        if g:
            return {**base, **g}

    # Ellipse
    if 'SketchEllipse' in otype:
        try:
            geom = entity.geometry
            return {
                **base,
                'kind': 'ellipse',
                'center': _point2(geom.center),
                'majorAxis': [round(float(geom.majorAxis.x), 6), round(float(geom.majorAxis.y), 6)],
                'majorRadius': mm(geom.majorRadius),
                'minorRadius': mm(geom.minorRadius),
            }
        except Exception:
            pass

    # Elliptical arc
    if 'SketchEllipticalArc' in otype:
        try:
            geom = entity.geometry
            ev = geom.evaluator
            ok, sp, ep = ev.getParameterExtents()
            pts = {}
            if ok:
                for label, p in (('start', sp), ('mid', (sp + ep) * 0.5), ('end', ep)):
                    res = ev.getPointAtParameter(p)
                    if isinstance(res, (tuple, list)) and len(res) >= 2 and res[0] and res[1] is not None:
                        pts[label] = _point2(res[1])
            return {
                **base,
                'kind': 'ellipticalArc',
                'center': _point2(geom.center),
                'majorAxis': [round(float(geom.majorAxis.x), 6), round(float(geom.majorAxis.y), 6)],
                'majorRadius': mm(geom.majorRadius),
                'minorRadius': mm(geom.minorRadius),
                'startAngleDeg': round(math.degrees(float(geom.startAngle)), 6),
                'endAngleDeg': round(math.degrees(float(geom.endAngle)), 6),
                **pts,
            }
        except Exception:
            pass

    # Fitted spline
    if 'SketchFittedSpline' in otype:
        fit_pts = []
        try:
            fp = entity.fitPoints
            for i in range(int(fp.count)):
                fit_pts.append(_point2(fp.item(i).geometry))
        except Exception:
            pass
        return {
            **base,
            'kind': 'fittedSpline',
            'fitPoints': fit_pts,
            'isClosed': _safe_bool(entity, 'isClosed', False),
            'nurbs': _dump_nurbs_2d(getattr(entity, 'geometry', None)),
            'samplePoints': _sample_curve_2d(entity, 24),
        }

    # Control point spline
    if 'SketchControlPointSpline' in otype:
        return {
            **base,
            'kind': 'controlPointSpline',
            'isClosed': _safe_bool(entity, 'isClosed', False),
            'nurbs': _dump_nurbs_2d(getattr(entity, 'geometry', None)),
            'samplePoints': _sample_curve_2d(entity, 24),
        }

    # Conic curve
    if 'SketchConicCurve' in otype:
        try:
            return {
                **base,
                'kind': 'conicCurve',
                'start': _point2(entity.startSketchPoint.geometry),
                'end': _point2(entity.endSketchPoint.geometry),
                'apex': _point2(entity.apexPoint.geometry),
                'rho': round(float(entity.rhoValue), 6),
                'samplePoints': _sample_curve_2d(entity, 16),
            }
        except Exception:
            pass

    # Fixed spline or unknown curve fallback: preserve NURBS + sampled points.
    return {
        **base,
        'kind': 'fixedSpline' if 'Spline' in otype else 'other',
        'nurbs': _dump_nurbs_2d(getattr(entity, 'geometry', None)),
        'samplePoints': _sample_curve_2d(entity, 24),
    }


def _dump_sketch_complete(sketch, component_name, design=None, restore_marker=True):
    curves = []
    curve_by_token = {}
    curve_entities = []
    try:
        coll = sketch.sketchCurves
        count = int(coll.count)
        for i in range(count):
            try:
                ent = coll.item(i)
                rec = _dump_sketch_curve(ent, len(curves))
                if rec:
                    idx = len(curves)
                    curves.append(rec)
                    curve_entities.append((idx, ent))
                    tok = rec.get('entityToken')
                    if tok:
                        curve_by_token[tok] = idx
            except Exception:
                continue
    except Exception:
        # Fallback to separate sub-collections if sketchCurves.count isn't iterable on a mock/older API.
        try:
            coll = sketch.sketchCurves
            for attr in ('sketchLines', 'sketchArcs', 'sketchCircles', 'sketchEllipses', 'sketchEllipticalArcs', 'sketchFittedSplines', 'sketchControlPointSplines', 'sketchConicCurves', 'sketchFixedSplines'):
                sub = getattr(coll, attr, None)
                if sub is None:
                    continue
                for i in range(int(sub.count)):
                    try:
                        ent = sub.item(i)
                        rec = _dump_sketch_curve(ent, len(curves))
                        if rec:
                            idx = len(curves)
                            curves.append(rec)
                            curve_entities.append((idx, ent))
                            tok = rec.get('entityToken')
                            if tok:
                                curve_by_token[tok] = idx
                    except Exception:
                        continue
        except Exception:
            pass

    points = []
    try:
        pts_coll = getattr(sketch, 'sketchPoints', None)
        if pts_coll is not None:
            for i in range(int(pts_coll.count)):
                try:
                    pt = pts_coll.item(i)
                    rec = {
                        'index': i,
                        'coords': _point2(pt.geometry),
                        'isFixed': _safe_bool(pt, 'isFixed', False),
                        'isReference': _safe_bool(pt, 'isReference', False),
                    }
                    tok = _safe_str(pt, 'entityToken')
                    if tok:
                        rec['entityToken'] = tok
                    points.append(rec)
                except Exception:
                    continue
    except Exception:
        pass

    texts = []
    try:
        txts = getattr(sketch, 'sketchTexts', None)
        if txts is not None:
            for i in range(int(txts.count)):
                try:
                    t = txts.item(i)
                    rec = {
                        'text': _safe_str(t, 'text'),
                        'fontName': _safe_str(t, 'fontName'),
                        'height': mm(getattr(t, 'height', 0.0)),
                        'angleDeg': round(math.degrees(float(getattr(t, 'angle', 0.0))), 6),
                        'isHorizontalFlip': _safe_bool(t, 'isHorizontalFlip', False),
                        'isVerticalFlip': _safe_bool(t, 'isVerticalFlip', False),
                    }
                    try:
                        pos = getattr(t, 'position', None)
                        if pos is not None:
                            rec['position'] = _point2(pos)
                    except Exception:
                        pass
                    try:
                        bb = _dump_bbox_mm(t.boundingBox)
                        if bb:
                            rec['bbox'] = bb
                    except Exception:
                        pass
                    texts.append(rec)
                except Exception:
                    continue
    except Exception:
        pass

    def _ref_entity(ent):
        if ent is None:
            return None
        tok = _safe_str(ent, 'entityToken')
        if tok and tok in curve_by_token:
            return {'curveIndex': curve_by_token[tok], 'entityToken': tok}
        otype = str(getattr(ent, 'objectType', '')).rsplit('::', 1)[-1]
        if 'SketchPoint' in otype:
            try:
                return {'kind': 'point', 'coords': _point2(ent.geometry), **({'entityToken': tok} if tok else {})}
            except Exception:
                pass
        return {'objectType': otype, **({'entityToken': tok} if tok else {})}

    constraints = []
    try:
        cons = getattr(sketch, 'geometricConstraints', None)
        if cons is not None:
            for i in range(int(cons.count)):
                try:
                    c = cons.item(i)
                    kind = str(getattr(c, 'objectType', '')).rsplit('::', 1)[-1]
                    rec = {'kind': kind, 'isDeletable': _safe_bool(c, 'isDeletable', True)}
                    refs = {}
                    for attr in ('entity', 'entityOne', 'entityTwo', 'line', 'lineOne', 'lineTwo', 'point', 'pointOne', 'pointTwo', 'symmetryLine', 'curveOne', 'curveTwo'):
                        val = getattr(c, attr, None)
                        if val is not None:
                            r = _ref_entity(val)
                            if r:
                                refs[attr] = r
                    if refs:
                        rec['refs'] = refs
                    constraints.append(rec)
                except Exception:
                    continue
    except Exception:
        pass

    dimensions = []
    try:
        dims = getattr(sketch, 'sketchDimensions', None)
        if dims is not None:
            for i in range(int(dims.count)):
                try:
                    d = dims.item(i)
                    kind = str(getattr(d, 'objectType', '')).rsplit('::', 1)[-1]
                    rec = {
                        'kind': kind,
                        'isDriving': _safe_bool(d, 'isDriving', True),
                    }
                    p = _safe_param_dict(getattr(d, 'parameter', None))
                    if p:
                        rec['parameter'] = p
                    try:
                        tp = getattr(d, 'textPosition', None)
                        if tp is not None:
                            rec['textPosition'] = _point2(tp)
                    except Exception:
                        pass
                    refs = {}
                    for attr in ('entity', 'entityOne', 'entityTwo', 'line', 'lineOne', 'lineTwo', 'point', 'pointOne', 'pointTwo'):
                        val = getattr(d, attr, None)
                        if val is not None:
                            r = _ref_entity(val)
                            if r:
                                refs[attr] = r
                    if refs:
                        rec['refs'] = refs
                    dimensions.append(rec)
                except Exception:
                    continue
    except Exception:
        pass

    profiles = []
    try:
        profs = getattr(sketch, 'profiles', None)
        if profs is not None:
            for i in range(int(profs.count)):
                try:
                    prof = profs.item(i)
                    prec = {'index': i}
                    try:
                        ap = prof.areaProperties()
                        if ap is not None:
                            prec['areaMm2'] = round(float(ap.area) * 100.0, 4)
                            if getattr(ap, 'centroid', None) is not None:
                                prec['centroid'] = point_mm(ap.centroid)
                    except Exception:
                        pass
                    loops_out = []
                    try:
                        loops = prof.profileLoops
                        for li in range(int(loops.count)):
                            loop = loops.item(li)
                            lcurves = []
                            pcurves = loop.profileCurves
                            for ci in range(int(pcurves.count)):
                                pc = pcurves.item(ci)
                                sk_ent = getattr(pc, 'sketchEntity', None)
                                tok = _safe_str(sk_ent, 'entityToken')
                                if tok and tok in curve_by_token:
                                    lcurves.append(curve_by_token[tok])
                                else:
                                    geom = entity_geometry(sk_ent) if sk_ent is not None else None
                                    if geom is not None:
                                        matched = curve_index_for(geom, curves)
                                        if matched is not None:
                                            lcurves.append(matched)
                            loops_out.append({
                                'isOuter': _safe_bool(loop, 'isOuter', li == 0),
                                'curves': lcurves,
                            })
                    except Exception:
                        pass
                    prec['loops'] = loops_out
                    profiles.append(prec)
                except Exception:
                    continue
    except Exception:
        pass

    ref_plane = None
    try:
        rp = getattr(sketch, 'referencePlane', None)
        ref_plane = _dump_plane_ref(rp)
    except Exception:
        # Fusion requires rolling the timeline just before a face-hosted sketch to read its referencePlane.
        if design is not None:
            saved_pos = None
            if restore_marker:
                try:
                    tl = getattr(design, 'timeline', None)
                    if tl is not None:
                        saved_pos = tl.markerPosition
                except Exception:
                    saved_pos = None
            try:
                _roll_to(design, sketch)
                rp = getattr(sketch, 'referencePlane', None)
                ref_plane = _dump_plane_ref(rp)
            except Exception:
                ref_plane = None
            finally:
                if restore_marker and saved_pos is not None:
                    try:
                        design.timeline.markerPosition = saved_pos
                    except Exception:
                        pass

    return {
        'id': 'sketch:%s:%s' % (component_name, _safe_str(sketch, 'name', 'Sketch')),
        'name': _safe_str(sketch, 'name', 'Sketch'),
        'component': component_name,
        'timelineIndex': _timeline_index(sketch, -1),
        'isSuppressed': _safe_bool(sketch, 'isSuppressed', False),
        'isVisible': _safe_bool(sketch, 'isVisible', True),
        'frame': _frame_of(sketch),
        'referencePlane': ref_plane,
        'curves': curves,
        'points': points,
        'texts': texts,
        'constraints': constraints,
        'dimensions': dimensions,
        'profiles': profiles,
    }


def _dump_construction_for_component(comp, comp_name):
    planes = []
    axes = []
    points = []
    try:
        cplanes = getattr(comp, 'constructionPlanes', None)
        if cplanes is not None:
            for i in range(int(cplanes.count)):
                try:
                    cp = cplanes.item(i)
                    rec = {
                        'name': _safe_str(cp, 'name', 'Plane'),
                        'component': comp_name,
                        'timelineIndex': _timeline_index(cp, -1),
                        'isSuppressed': _safe_bool(cp, 'isSuppressed', False),
                        'isVisible': _safe_bool(cp, 'isVisible', True),
                    }
                    try:
                        geom = cp.geometry
                        rec['origin'] = point_mm(geom.origin)
                        rec['xAxis'] = vec_mm(geom.uDirection)
                        rec['yAxis'] = vec_mm(geom.vDirection)
                        rec['normal'] = vec_mm(geom.normal)
                    except Exception:
                        pass
                    defn = getattr(cp, 'definition', None)
                    if defn is not None:
                        rec['definitionType'] = str(getattr(defn, 'objectType', '')).rsplit('::', 1)[-1]
                        dinfo = {}
                        for p_attr in ('offset', 'angle', 'distance'):
                            p_val = getattr(defn, p_attr, None)
                            if p_val is not None:
                                pd = _safe_param_dict(p_val)
                                if pd:
                                    dinfo[p_attr] = pd
                        for r_attr in ('planarEntity', 'planarEntityOne', 'planarEntityTwo'):
                            r_val = getattr(defn, r_attr, None)
                            if r_val is not None:
                                pr = _dump_plane_ref(r_val)
                                if pr:
                                    dinfo[r_attr] = pr
                        if dinfo:
                            rec['definition'] = dinfo
                    planes.append(rec)
                except Exception:
                    continue
    except Exception:
        pass

    try:
        caxes = getattr(comp, 'constructionAxes', None)
        if caxes is not None:
            for i in range(int(caxes.count)):
                try:
                    ca = caxes.item(i)
                    rec = {
                        'name': _safe_str(ca, 'name', 'Axis'),
                        'component': comp_name,
                        'timelineIndex': _timeline_index(ca, -1),
                        'isSuppressed': _safe_bool(ca, 'isSuppressed', False),
                        'isVisible': _safe_bool(ca, 'isVisible', True),
                    }
                    try:
                        geom = ca.geometry
                        rec['origin'] = point_mm(geom.origin)
                        rec['direction'] = vec_mm(geom.direction)
                    except Exception:
                        pass
                    defn = getattr(ca, 'definition', None)
                    if defn is not None:
                        rec['definitionType'] = str(getattr(defn, 'objectType', '')).rsplit('::', 1)[-1]
                    axes.append(rec)
                except Exception:
                    continue
    except Exception:
        pass

    try:
        cpts = getattr(comp, 'constructionPoints', None)
        if cpts is not None:
            for i in range(int(cpts.count)):
                try:
                    cpt = cpts.item(i)
                    rec = {
                        'name': _safe_str(cpt, 'name', 'Point'),
                        'component': comp_name,
                        'timelineIndex': _timeline_index(cpt, -1),
                        'isSuppressed': _safe_bool(cpt, 'isSuppressed', False),
                        'isVisible': _safe_bool(cpt, 'isVisible', True),
                    }
                    try:
                        rec['position'] = point_mm(cpt.geometry)
                    except Exception:
                        pass
                    defn = getattr(cpt, 'definition', None)
                    if defn is not None:
                        rec['definitionType'] = str(getattr(defn, 'objectType', '')).rsplit('::', 1)[-1]
                    points.append(rec)
                except Exception:
                    continue
    except Exception:
        pass

    return planes, axes, points


def _dump_feature_detail(feature, short_kind):
    """Rich typed detail extractor for Fusion features (complements modelParameters)."""
    detail = {}
    try:
        if short_kind == 'extrude':
            detail['operation'] = _safe_str(feature, 'operation')
            try:
                detail['isThin'] = _safe_bool(feature, 'isThinExtrude', False)
            except Exception:
                pass
            for attr in ('extentOne', 'extentTwo', 'startExtent'):
                ext = getattr(feature, attr, None)
                if ext is not None:
                    einfo = {'type': str(getattr(ext, 'objectType', '')).rsplit('::', 1)[-1]}
                    for p_attr in ('distance', 'taperAngle', 'offset'):
                        pv = getattr(ext, p_attr, None)
                        if pv is not None:
                            pd = _safe_param_dict(pv)
                            if pd:
                                einfo[p_attr] = pd
                    ent = getattr(ext, 'entity', None) or getattr(ext, 'profilePlane', None)
                    if ent is not None:
                        pr = _dump_plane_ref(ent)
                        if pr:
                            einfo['entity'] = pr
                    detail[attr] = einfo
            taper1 = _safe_param_dict(getattr(feature, 'taperAngleOne', None))
            taper2 = _safe_param_dict(getattr(feature, 'taperAngleTwo', None))
            if taper1:
                detail['taperAngleOne'] = taper1
            if taper2:
                detail['taperAngleTwo'] = taper2
        elif short_kind == 'revolve':
            detail['operation'] = _safe_str(feature, 'operation')
            axis = getattr(feature, 'axis', None)
            if axis is not None:
                try:
                    g = axis.geometry
                    detail['axis'] = {
                        'origin': point_mm(getattr(g, 'origin', getattr(g, 'startPoint', None))),
                        'direction': vec_mm(g.direction) if hasattr(g, 'direction') else None,
                    }
                except Exception:
                    pass
            ext = getattr(feature, 'extentDefinition', None)
            if ext is not None:
                detail['extentType'] = str(getattr(ext, 'objectType', '')).rsplit('::', 1)[-1]
                for p_attr in ('angle', 'angleOne', 'angleTwo'):
                    pv = getattr(ext, p_attr, None)
                    if pv is not None:
                        pd = _safe_param_dict(pv)
                        if pd:
                            detail[p_attr] = pd
        elif short_kind == 'fillet':
            sets_out = []
            esets = getattr(feature, 'edgeSets', None)
            if esets is not None:
                for i in range(int(esets.count)):
                    es = esets.item(i)
                    srec = {
                        'type': str(getattr(es, 'objectType', '')).rsplit('::', 1)[-1],
                        'isTangentChain': _safe_bool(es, 'isTangentChain', True),
                    }
                    for p_attr in ('radius', 'startRadius', 'endRadius', 'chordLength'):
                        pv = getattr(es, p_attr, None)
                        if pv is not None:
                            pd = _safe_param_dict(pv)
                            if pd:
                                srec[p_attr] = pd
                    edges_out = []
                    edges = getattr(es, 'edges', None)
                    if edges is not None:
                        for ei in range(int(edges.count)):
                            et = _dump_edge_target(edges.item(ei))
                            if et:
                                edges_out.append(et)
                    srec['edges'] = edges_out
                    sets_out.append(srec)
            detail['edgeSets'] = sets_out
        elif short_kind == 'chamfer':
            sets_out = []
            esets = getattr(feature, 'edgeSets', None)
            if esets is not None:
                for i in range(int(esets.count)):
                    es = esets.item(i)
                    srec = {
                        'type': str(getattr(es, 'objectType', '')).rsplit('::', 1)[-1],
                        'isTangentChain': _safe_bool(es, 'isTangentChain', True),
                        'isFlipped': _safe_bool(es, 'isFlipped', False),
                    }
                    for p_attr in ('distance', 'distanceOne', 'distanceTwo', 'angle'):
                        pv = getattr(es, p_attr, None)
                        if pv is not None:
                            pd = _safe_param_dict(pv)
                            if pd:
                                srec[p_attr] = pd
                    edges_out = []
                    edges = getattr(es, 'edges', None)
                    if edges is not None:
                        for ei in range(int(edges.count)):
                            edge = edges.item(ei)
                            et = _dump_edge_target(edge)
                            if et:
                                et['faces'] = _edge_face_targets(edge)
                                edges_out.append(et)
                    srec['edges'] = edges_out
                    sets_out.append(srec)
            detail['edgeSets'] = sets_out
        elif short_kind == 'shell':
            for p_attr in ('insideThickness', 'outsideThickness'):
                pv = getattr(feature, p_attr, None)
                if pv is not None:
                    pd = _safe_param_dict(pv)
                    if pd:
                        detail[p_attr] = pd
            detail['isTangentChain'] = _safe_bool(feature, 'isTangentChain', True)
            faces_out = []
            faces = getattr(feature, 'inputEntities', None)
            if faces is not None:
                for fi in range(int(faces.count)):
                    ft = _dump_face_target(faces.item(fi))
                    if ft:
                        faces_out.append(ft)
            detail['faces'] = faces_out
        elif short_kind == 'hole':
            for p_attr in ('holeDiameter', 'tipAngle', 'counterboreDiameter', 'counterboreDepth', 'countersinkDiameter', 'countersinkAngle'):
                pv = getattr(feature, p_attr, None)
                if pv is not None:
                    pd = _safe_param_dict(pv)
                    if pd:
                        detail[p_attr] = pd
            try:
                pos = getattr(feature, 'position', None)
                if pos is not None:
                    detail['position'] = point_mm(pos)
            except Exception:
                pass
            try:
                d = getattr(feature, 'direction', None)
                if d is not None:
                    detail['direction'] = vec_mm(d)
            except Exception:
                pass
            detail['isDefaultDirection'] = _safe_bool(feature, 'isDefaultDirection', True)
            detail['holeTapType'] = _safe_str(feature, 'holeTapType')
        elif short_kind in ('rectangularPattern', 'circularPattern', 'pathPattern'):
            for p_attr in ('quantityOne', 'quantityTwo', 'distanceOne', 'distanceTwo', 'quantity', 'totalAngle'):
                pv = getattr(feature, p_attr, None)
                if pv is not None:
                    pd = _safe_param_dict(pv)
                    if pd:
                        detail[p_attr] = pd
            detail['isSymmetric'] = _safe_bool(feature, 'isSymmetric', False)
            detail['isSymmetricInDirectionOne'] = _safe_bool(feature, 'isSymmetricInDirectionOne', False)
            detail['isSymmetricInDirectionTwo'] = _safe_bool(feature, 'isSymmetricInDirectionTwo', False)
        elif short_kind == 'mirror':
            mp = getattr(feature, 'mirrorPlane', None)
            if mp is not None:
                detail['mirrorPlane'] = _dump_plane_ref(mp)
            detail['isCombine'] = _safe_bool(feature, 'isCombine', False)
            ents = getattr(feature, 'inputEntities', None)
            if ents is not None:
                in_list = []
                try:
                    for i in range(int(ents.count)):
                        item = ents.item(i)
                        if item is None:
                            continue
                        ot = _safe_str(item, 'objectType')
                        short_ot = ot.split('::')[-1] if '::' in ot else ot
                        rec = {'name': _safe_str(item, 'name'), 'entityType': short_ot}
                        described = _describe_body(item)
                        if described:
                            rec['kind'] = 'body'
                            rec['body'] = described
                        elif 'Feature' in short_ot:
                            rec['kind'] = 'feature'
                        elif 'Face' in short_ot:
                            rec['kind'] = 'face'
                            ft = _dump_face_target(item)
                            if ft:
                                rec.update(ft)
                            bdesc = _describe_body(getattr(item, 'body', None))
                            if bdesc:
                                rec['body'] = bdesc
                        else:
                            rec['kind'] = 'entity'
                        in_list.append(rec)
                except Exception:
                    pass
                if in_list:
                    detail['inputEntities'] = in_list
        elif short_kind == 'splitBody':
            detail['isSplittingToolExtended'] = _safe_bool(feature, 'isSplittingToolExtended', True)
            st = getattr(feature, 'splittingTool', None)
            if st is not None:
                detail['splittingTool'] = _dump_plane_ref(st)
            bts = getattr(feature, 'bodyToSplit', None)
            if bts is not None:
                described = _describe_body(bts)
                if described:
                    detail['bodyToSplit'] = described
        elif short_kind == 'combine':
            detail['operation'] = _safe_str(feature, 'operation')
            detail['isKeepToolBodies'] = _safe_bool(feature, 'isKeepToolBodies', False)
            tb = _describe_body(getattr(feature, 'targetBody', None))
            if tb:
                detail['targetBody'] = tb
            tools = getattr(feature, 'toolBodies', None)
            if tools is not None:
                tlist = []
                try:
                    for i in range(int(tools.count)):
                        d = _describe_body(tools.item(i))
                        if d:
                            tlist.append(d)
                except Exception:
                    pass
                if tlist:
                    detail['toolBodies'] = tlist
        elif short_kind == 'draft':
            detail['isSymmetric'] = _safe_bool(feature, 'isSymmetric', False)
            detail['isTangentChain'] = _safe_bool(feature, 'isTangentChain', True)
        elif short_kind == 'move':
            mat = getattr(feature, 'transform2', None) or getattr(feature, 'transform', None)
            if mat is not None:
                m = _dump_matrix_mm(mat)
                if m:
                    detail['transform'] = m
            ents = getattr(feature, 'inputEntities', None)
            if ents is not None:
                mlist = []
                try:
                    for i in range(int(ents.count)):
                        d = _describe_body(ents.item(i))
                        if d:
                            mlist.append(d)
                except Exception:
                    pass
                if mlist:
                    detail['inputEntities'] = mlist
        elif short_kind == 'loft':
            detail['isClosed'] = _safe_bool(feature, 'isClosed', False)
            detail['isSolid'] = _safe_bool(feature, 'isSolid', True)
            detail['operation'] = _safe_str(feature, 'operation')
            try:
                ls = getattr(feature, 'loftSections', None)
                if ls is not None:
                    detail['sectionCount'] = int(ls.count)
            except Exception:
                pass
        elif short_kind == 'sweep':
            detail['operation'] = _safe_str(feature, 'operation')
            detail['orientation'] = _safe_str(feature, 'orientation')
            for p_attr in ('twistAngle', 'taperAngle', 'distanceOne', 'distanceTwo'):
                pv = getattr(feature, p_attr, None)
                if pv is not None:
                    pd = _safe_param_dict(pv)
                    if pd:
                        detail[p_attr] = pd
    except Exception:
        pass
    return detail


def _serialize_manifest_feature(design, feature, order, curves_for_sketch):
    kind = short_type(feature)
    if kind == 'extrude':
        return serialize_extrude(feature, order, curves_for_sketch)
    if kind == 'revolve':
        return serialize_revolve(feature, order, curves_for_sketch)
    if kind == 'loft':
        return serialize_loft(feature, order, curves_for_sketch)
    if kind == 'scale':
        return serialize_scale(design, feature, order)
    if kind == 'fillet':
        return serialize_edges_feature(feature, order, 'fillet')
    if kind == 'chamfer':
        return serialize_edges_feature(feature, order, 'chamfer')
    if kind == 'move':
        return serialize_move(feature, order)
    if kind == 'copypastebody':
        return serialize_bodies_feature(feature, order, 'copy')
    if kind == 'remove':
        return serialize_bodies_feature(feature, order, 'remove')
    if kind == 'offsetfaces':
        return serialize_faces_feature(feature, order, 'offsetfaces')
    if kind == 'deleteface':
        return serialize_faces_feature(feature, order, 'deleteface')
    if kind == 'splitBody':
        return serialize_split(feature, order)
    if kind == 'mirror':
        return serialize_mirror(feature, order)
    if kind == 'combine':
        return serialize_combine(feature, order)
    if kind == 'sweep':
        return serialize_sweep(feature, order, curves_for_sketch)
    if kind == 'patternRect':
        return serialize_pattern_rect(feature, order)
    if kind == 'feature' and (feature.name or '').lower().startswith('moveface'):
        return serialize_moveface_by_diff(design, feature, order)
    return unsupported(feature, order)


def build_complete_dump(document, seed_entry=None, manifest=None, progress_cb=None, build_manifest_inline=False):
    """Complete v2 design dump: captures every component, sketch, curve, constraint,
    dimension, construction geometry, parameter, appearance, named view, and timeline
    feature so the user exports ONCE from Fusion 360 and never needs to return."""
    design = adsk.fusion.Design.cast(document.products.itemByProductType('DesignProductType'))
    if design is None:
        raise RuntimeError('%s is not a Fusion design.' % (document.name or 'That document'))

    root = design.rootComponent
    warnings = []
    seed = seed_entry or {}

    # Units
    default_units = 'mm'
    try:
        um = getattr(design, 'unitsManager', None)
        if um is not None:
            default_units = _safe_str(um, 'defaultLengthUnits', 'mm') or 'mm'
    except Exception:
        pass

    # Parameters: both userParameters and modelParameters
    user_params = []
    try:
        ups = getattr(design, 'userParameters', None)
        if ups is not None:
            for i in range(int(ups.count)):
                pd = _safe_param_dict(ups.item(i))
                if pd:
                    user_params.append(pd)
    except Exception:
        warnings.append('Could not read userParameters.')

    model_params = []
    try:
        all_p = getattr(design, 'allParameters', None)
        if all_p is not None:
            user_names = set(p.get('name') for p in user_params if p.get('name'))
            for i in range(int(all_p.count)):
                p = all_p.item(i)
                if _safe_str(p, 'name') in user_names:
                    continue
                pd = _safe_param_dict(p)
                if pd:
                    model_params.append(pd)
    except Exception:
        pass

    # Appearances
    appearances = []
    try:
        apps = getattr(design, 'appearances', None)
        if apps is not None:
            for i in range(int(apps.count)):
                a = apps.item(i)
                appearances.append({'name': _safe_str(a, 'name'), 'id': _safe_str(a, 'id')})
    except Exception:
        pass

    # Named views
    named_views = []
    try:
        nvs = getattr(design, 'namedViews', None)
        if nvs is not None:
            for i in range(int(nvs.count)):
                nv = nvs.item(i)
                vrec = {'name': _safe_str(nv, 'name')}
                cam = getattr(nv, 'camera', None)
                if cam is not None:
                    try:
                        vrec['eye'] = point_mm(cam.eye)
                        vrec['target'] = point_mm(cam.target)
                        vrec['up'] = vec_mm(cam.upVector)
                        vrec['viewExtents'] = mm(getattr(cam, 'viewExtents', 0.0))
                    except Exception:
                        pass
                named_views.append(vrec)
    except Exception:
        pass

    # Components, occurrences, bodies, sketches, construction geometry
    comp_list = []
    try:
        ac = getattr(design, 'allComponents', None)
        if ac is not None and int(ac.count) > 0:
            for i in range(int(ac.count)):
                comp_list.append(ac.item(i))
    except Exception:
        pass
    if not comp_list:
        comp_list = [root]

    original_marker = None
    collapsed_groups = []
    try:
        tl_init = getattr(design, 'timeline', None)
        if tl_init is not None:
            original_marker = tl_init.markerPosition
            if tl_init.markerPosition < tl_init.count:
                tl_init.markerPosition = tl_init.count
            try:
                tg = tl_init.timelineGroups
                for gi in range(int(tg.count)):
                    grp = tg.item(gi)
                    if grp is not None and getattr(grp, 'isCollapsed', False):
                        grp.isCollapsed = False
                        collapsed_groups.append(grp)
            except Exception:
                pass
    except Exception:
        original_marker = None

    manifest_params = []
    manifest_curves_for_sketch = {}
    manifest_sketch_info = {}
    manifest_root_sketch_tokens = set()
    manifest_steps = []
    manifest_warnings = []
    if build_manifest_inline:
        for p in user_params:
            manifest_params.append({
                'name': p.get('name') or '',
                'expression': p.get('expression') or '',
                'unit': p.get('unit') or '',
                **({'comment': p['comment']} if p.get('comment') else {}),
            })
        try:
            r_sks = [root.sketches.item(i) for i in range(int(root.sketches.count))]
        except Exception:
            r_sks = []
        for sk in r_sks:
            tok = _safe_str(sk, 'entityToken')
            if tok:
                manifest_root_sketch_tokens.add(tok)
            try:
                curves, found, dropped = serialize_sketch(sk)
            except Exception:
                curves, found, dropped = [], {}, ['the sketch']
            try:
                texts = serialize_sketch_texts(sk)
            except Exception:
                texts = []
            try:
                sketch_constraints, sketch_dimensions = serialize_sketch_constraints_and_dimensions(sk)
            except Exception:
                sketch_constraints, sketch_dimensions = [], []
            if texts:
                found['texts'] = len(texts)
            manifest_curves_for_sketch[sk.name] = curves
            reason = ''
            if dropped:
                total_c = len(curves) + len(dropped)
                reason = 'Sketch %s: %d of %d curves came across (%s could not be read).' % (
                    sk.name,
                    len(curves),
                    total_c,
                    ', '.join(sorted(set(dropped))),
                )
            elif not curves and not texts:
                reason = 'Sketch %s has no lines, arcs, or circles.' % sk.name
            if reason:
                manifest_warnings.append(reason)
            manifest_sketch_info[sk.name] = {
                'curves': curves,
                'texts': texts,
                'constraints': sketch_constraints,
                'dimensions': sketch_dimensions,
                'reason': reason,
                'found': {k: v for k, v in (found or {}).items() if v},
            }

    components_out = []
    all_sketches = []
    pending_sketches = []
    all_planes = []
    all_axes = []
    all_points = []

    for ci, comp in enumerate(comp_list):
        comp_name = _safe_str(comp, 'name', 'Component%d' % ci)
        comp_bodies = []
        try:
            bs = getattr(comp, 'bRepBodies', None)
            if bs is not None:
                for bi in range(int(bs.count)):
                    comp_bodies.append(_dump_body_summary(bs.item(bi)))
        except Exception:
            pass
        comp_meshes = []
        try:
            ms = getattr(comp, 'meshBodies', None)
            if ms is not None:
                for mi in range(int(ms.count)):
                    mb = ms.item(mi)
                    mrec = {
                        'name': _safe_str(mb, 'name', 'Mesh'),
                        'isVisible': _safe_bool(mb, 'isVisible', True),
                    }
                    bb = _dump_bbox_mm(getattr(mb, 'boundingBox', None))
                    if bb:
                        mrec['bbox'] = bb
                    comp_meshes.append(mrec)
        except Exception:
            pass
        comp_occs = []
        try:
            occs = getattr(comp, 'occurrences', None)
            if occs is not None:
                for oi in range(int(occs.count)):
                    occ = occs.item(oi)
                    comp_occs.append({
                        'name': _safe_str(occ, 'name'),
                        'fullPathName': _safe_str(occ, 'fullPathName'),
                        'componentName': _safe_str(getattr(occ, 'component', None), 'name'),
                        'transform': _dump_matrix_mm(getattr(occ, 'transform2', None) or getattr(occ, 'transform', None)),
                        'isVisible': _safe_bool(occ, 'isVisible', True),
                        'isLightBulbOn': _safe_bool(occ, 'isLightBulbOn', True),
                        'isGrounded': _safe_bool(occ, 'isGrounded', False),
                    })
        except Exception:
            pass

        components_out.append({
            'name': comp_name,
            'id': _safe_str(comp, 'id'),
            'partNumber': _safe_str(comp, 'partNumber'),
            'description': _safe_str(comp, 'description'),
            'isRoot': comp == root,
            'bodies': comp_bodies,
            'meshBodies': comp_meshes,
            'occurrences': comp_occs,
        })

        # Construction geometry for this component
        pl, ax, pt = _dump_construction_for_component(comp, comp_name)
        all_planes.extend(pl)
        all_axes.extend(ax)
        all_points.extend(pt)

        # Collect sketches while timeline is at tip; sort & read them in a single forward
        # pass below so face-hosted sketches never bounce the timeline back to tip N times.
        try:
            sks = getattr(comp, 'sketches', None)
            if sks is not None:
                for si in range(int(sks.count)):
                    sk_item = sks.item(si)
                    pending_sketches.append((_timeline_index(sk_item, si), comp_name, sk_item))
        except Exception:
            pass

    pending_sketches.sort(key=lambda item: item[0])
    total_sk = len(pending_sketches)
    for si, (_sk_tl, comp_name, sk_item) in enumerate(pending_sketches):
        if progress_cb is not None and total_sk > 0 and (si == 0 or (si + 1) % 20 == 0 or si + 1 == total_sk):
            try:
                pct = (72 if build_manifest_inline else 86) + int(6 * (si + 1) / max(1, total_sk))
                progress_cb(pct, 'Reading sketches (%d / %d)…' % (si + 1, total_sk))
            except Exception:
                pass
            try:
                adsk.doEvents()
            except Exception:
                pass
        try:
            all_sketches.append(_dump_sketch_complete(sk_item, comp_name, design=design, restore_marker=False))
        except Exception as err:
            warnings.append('Sketch %d in %s: %s' % (si, comp_name, err))

    all_sketches.sort(key=lambda s: int(s.get('timelineIndex', -1)))

    # Complete timeline dump (every item including suppressed & groups)
    timeline_out = []
    try:
        tl = getattr(design, 'timeline', None)
        if tl is not None:
            if original_marker is not None:
                try:
                    tl.markerPosition = original_marker
                except Exception:
                    pass
            tl_count = int(tl.count)
            seen_manifest_sketches = set()
            for ti in range(tl_count):
                if progress_cb is not None and tl_count > 0 and (ti == 0 or (ti + 1) % 20 == 0 or ti + 1 == tl_count):
                    try:
                        base_pct = 78 if build_manifest_inline else 90
                        span_pct = 17 if build_manifest_inline else 5
                        pct = base_pct + int(span_pct * (ti + 1) / max(1, tl_count))
                        progress_cb(pct, 'Walking timeline (%d / %d)…' % (ti + 1, tl_count))
                    except Exception:
                        pass
                    try:
                        adsk.doEvents()
                    except Exception:
                        pass
                try:
                    t_obj = tl.item(ti)
                    ent = None
                    try:
                        ent = t_obj.entity
                    except Exception:
                        ent = None
                    otype = str(getattr(ent, 'objectType', '')).rsplit('::', 1)[-1] if ent is not None else ''
                    skind = short_type(ent) if ent is not None else ''
                    comp_name = ''
                    ent_parent = None
                    try:
                        ent_parent = getattr(ent, 'parentComponent', None)
                        if ent_parent is not None:
                            comp_name = _safe_str(ent_parent, 'name')
                    except Exception:
                        pass
                    trec = {
                        'index': int(getattr(t_obj, 'index', ti)),
                        'name': _safe_str(t_obj, 'name') or _safe_str(ent, 'name') or ('Step %d' % ti),
                        'entityType': otype,
                        'shortType': skind,
                        'component': comp_name,
                        'isSuppressed': _safe_bool(t_obj, 'isSuppressed', False),
                        'isGroup': _safe_bool(t_obj, 'isGroup', False),
                        'healthState': _safe_str(t_obj, 'healthState'),
                    }
                    err_msg = _safe_str(t_obj, 'errorOrWarningMessage')
                    if err_msg:
                        trec['errorOrWarningMessage'] = err_msg
                    if ent is not None:
                        is_root_ent = (ent_parent == root) if ent_parent is not None else False
                        if build_manifest_inline and is_root_ent and skind == 'sketch':
                            sk_name = _safe_str(ent, 'name')
                            if sk_name and sk_name in manifest_sketch_info and sk_name not in seen_manifest_sketches:
                                seen_manifest_sketches.add(sk_name)
                                minfo = manifest_sketch_info[sk_name]
                                mstep = {
                                    'kind': 'sketch',
                                    'id': 'sketch:%s' % sk_name,
                                    'name': sk_name,
                                    'frame': _frame_of(ent),
                                    'curves': minfo['curves'],
                                    'found': minfo.get('found') or {},
                                }
                                if minfo.get('texts'):
                                    mstep['texts'] = minfo['texts']
                                if minfo.get('constraints'):
                                    mstep['constraints'] = minfo['constraints']
                                if minfo.get('dimensions'):
                                    mstep['dimensions'] = minfo['dimensions']
                                if minfo.get('reason'):
                                    mstep['reason'] = minfo['reason']
                                manifest_steps.append(mstep)
                        # Roll timeline before the feature so Fusion exposes edgeSets/faces/profiles/modelParameters.
                        if skind and not trec['isSuppressed'] and skind != 'sketch':
                            _roll_to(design, ent)
                        if build_manifest_inline and is_root_ent and skind != 'sketch' and not trec['isGroup']:
                            is_sk_feat = False
                            try:
                                is_sk_feat = adsk.fusion.SketchFeature.cast(ent) is not None
                            except Exception:
                                is_sk_feat = False
                            is_feat = False
                            try:
                                is_feat = adsk.fusion.Feature.cast(ent) is not None
                            except Exception:
                                is_feat = False
                            if is_feat and not is_sk_feat:
                                if trec['isSuppressed']:
                                    manifest_warnings.append('%s is suppressed in Fusion and was left out.' % (trec['name'] or 'A feature'))
                                else:
                                    manifest_steps.append(_serialize_manifest_feature(design, ent, trec['index'], manifest_curves_for_sketch))
                        mparams = _dump_model_params_of(ent)
                        if mparams:
                            trec['modelParameters'] = mparams
                        if skind and not trec['isSuppressed']:
                            detail = _dump_feature_detail(ent, skind)
                            if detail:
                                trec['detail'] = detail
                        # Resulting bodies (roll past the feature if needed so its output bodies exist).
                        try:
                            if skind and not trec['isSuppressed'] and skind != 'sketch':
                                try:
                                    tl.markerPosition = int(getattr(t_obj, 'index', ti)) + 1
                                except Exception:
                                    pass
                            fb = getattr(ent, 'bodies', None)
                            if fb is not None and int(fb.count) > 0:
                                trec['resultBodies'] = [_dump_body_summary(fb.item(bi)) for bi in range(int(fb.count))]
                        except Exception:
                            pass
                    timeline_out.append(trec)
                except Exception as err:
                    warnings.append('Timeline item %d: %s' % (ti, err))
    except Exception:
        pass
    finally:
        try:
            if original_marker is not None:
                design.timeline.markerPosition = original_marker
        except Exception:
            pass
        for grp in collapsed_groups:
            try:
                grp.isCollapsed = True
            except Exception:
                pass

    if build_manifest_inline:
        manifest = {
            'version': 1,
            'source': {
                'app': 'fusion',
                'designId': _design_id(document),
                'designName': document.name or 'Fusion design',
                'exportedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                'units': 'mm',
            },
            'parameters': manifest_params,
            'steps': manifest_steps,
            'warnings': manifest_warnings,
        }

    folder_segments = seed.get('folderSegments')
    if not isinstance(folder_segments, list):
        fp = (seed.get('folderPath') or seed.get('folder') or '').strip()
        folder_segments = [s.strip() for s in fp.split('/') if s.strip()] if fp else []

    dump_obj = {
        'version': DUMP_VERSION,
        'kind': 'kerno-fusion-dump',
        'source': {
            'app': 'fusion',
            'designId': normalize_design_id(seed.get('designId') or _design_id(document)),
            'designName': document.name or seed.get('name') or 'Fusion design',
            'hub': seed.get('hub') or '',
            'project': seed.get('project') or '',
            'folder': seed.get('folder') or '',
            'folderPath': seed.get('folderPath') or seed.get('folder') or '',
            'folderSegments': folder_segments,
            'version': seed.get('version') or '',
            'created': seed.get('created') or '',
            'updated': seed.get('updated') or '',
            'exportedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            'bridgeBuild': BRIDGE_BUILD,
            'units': default_units,
        },
        'parameters': {
            'user': user_params,
            'model': model_params,
        },
        'appearances': appearances,
        'namedViews': named_views,
        'components': components_out,
        'construction': {
            'planes': all_planes,
            'axes': all_axes,
            'points': all_points,
        },
        'sketches': all_sketches,
        'timeline': timeline_out,
        'replayManifest': manifest,
        'warnings': warnings,
    }
    if build_manifest_inline:
        return dump_obj, manifest
    return dump_obj


def _timeline_index(item, fallback):
    """Where this item sits on the timeline. Sketches before features when unknown."""
    try:
        timeline = item.timelineObject
        if timeline is not None:
            return int(timeline.index)
    except Exception:
        pass
    return fallback


def _design_id(document):
    try:
        data_file = document.dataFile
        if data_file:
            return data_file.id or data_file.name
    except Exception:
        pass
    return document.name or 'unsaved'


def _format_ts(val):
    if val in (None, ''):
        return ''
    if isinstance(val, (int, float)):
        try:
            sec = float(val)
            if sec > 1e12:
                sec /= 1000.0
            if sec > 0:
                return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(sec))
        except Exception:
            return ''
        return ''
    return str(val)


def _data_file_timestamp(data_file, attrs=('dateModified', 'dateTimeLastModified', 'dateCreated')):
    """Safely read updated/created timestamp across Fusion API versions."""
    for attr in attrs:
        try:
            val = getattr(data_file, attr, None)
        except Exception:
            val = None
        formatted = _format_ts(val)
        if formatted:
            return formatted
    return ''


def _data_file_created_timestamp(data_file):
    return _data_file_timestamp(data_file, attrs=('dateCreated', 'dateModified', 'dateTimeLastModified'))


def _iter_all_data_projects():
    """Return deduplicated Fusion projects across all hubs (Personal + Team) plus activeProject."""
    app = adsk.core.Application.get()
    data = getattr(app, 'data', None)
    if data is None:
        return [], 0

    out = []
    seen_keys = set()
    hub_count = 0

    def add_project(proj, hub_name=''):
        if proj is None:
            return
        try:
            pname = getattr(proj, 'name', '') or 'Untitled Project'
        except Exception:
            pname = 'Untitled Project'
        try:
            pid = getattr(proj, 'id', None)
        except Exception:
            pid = None
        if not pid:
            try:
                rf = getattr(proj, 'rootFolder', None)
                pid = getattr(rf, 'id', None)
            except Exception:
                pid = None
        dedup = str(pid) if pid else ('%s::%s' % (hub_name, pname))
        if dedup in seen_keys:
            return
        seen_keys.add(dedup)
        out.append({'project': proj, 'name': pname, 'hub': hub_name, 'id': dedup})

    try:
        hubs = getattr(data, 'dataHubs', None)
        if hubs is not None:
            hub_count = int(hubs.count)
            for h_idx in range(hub_count):
                try:
                    hub = hubs.item(h_idx)
                    h_name = getattr(hub, 'name', '') or ('Hub %d' % (h_idx + 1))
                    h_projects = getattr(hub, 'dataProjects', None)
                    if h_projects is not None:
                        for p_idx in range(h_projects.count):
                            add_project(h_projects.item(p_idx), h_name)
                except Exception as err:
                    _log_line('hub %d enumerate failed: %s' % (h_idx, err))
    except Exception as err:
        _log_line('dataHubs enumerate failed: %s' % err)

    try:
        projects = getattr(data, 'dataProjects', None)
        if projects is not None:
            for p_idx in range(projects.count):
                add_project(projects.item(p_idx), '')
    except Exception as err:
        _log_line('dataProjects enumerate failed: %s' % err)

    try:
        active_proj = getattr(data, 'activeProject', None)
        if active_proj is not None:
            add_project(active_proj, '')
    except Exception:
        pass

    return out, hub_count


# --- documents and cloud designs --------------------------------------------
def list_open_documents():
    app = adsk.core.Application.get()
    out = []
    try:
        documents = app.documents
    except Exception:
        return out
    for index in range(documents.count):
        document = documents.item(index)
        try:
            if document.products.itemByProductType('DesignProductType') is None:
                continue
        except Exception:
            continue
        name = document.name or 'Untitled'
        entry = {'id': 'open:%s' % name, 'name': name, 'open': True}
        try:
            df = document.dataFile
        except Exception:
            df = None
        if df:
            try:
                entry['id'] = 'file:%s' % df.id
            except Exception:
                pass
            try:
                entry['version'] = str(df.versionNumber)
            except Exception:
                pass
            try:
                entry['project'] = df.parentProject.name
            except Exception:
                pass
            try:
                entry['folder'] = df.parentFolder.name
            except Exception:
                pass
            ts = _data_file_timestamp(df)
            if ts:
                entry['updated'] = ts
            created_ts = _data_file_created_timestamp(df)
            if created_ts:
                entry['created'] = created_ts
        out.append(entry)
    return out


HUB_BUDGET_SECONDS = 8.0
HUB_MAX_FOLDERS = 60
HUB_MAX_FILES = 600
HUB_CACHE_SECONDS = 120.0


def list_cloud_designs(budget=HUB_BUDGET_SECONDS, max_folders=HUB_MAX_FOLDERS, max_files=HUB_MAX_FILES):
    """The cloud hub, time-boxed. Returns (designs, truncated)."""
    out = []
    truncated = False
    started = time.monotonic()
    try:
        project_entries, _hubs = _iter_all_data_projects()
    except Exception as error:
        raise RuntimeError('Fusion would not give up its data panel: %s' % error)

    for p_entry in project_entries:
        project = p_entry['project']
        project_name = p_entry['name']
        try:
            root_folder = project.rootFolder
        except Exception:
            continue
        queue = [(root_folder, 0)]
        visited = 0
        while queue and visited < max_folders:
            if time.monotonic() - started > budget or len(out) >= max_files:
                truncated = True
                break
            folder, depth = queue.pop(0)
            visited += 1
            try:
                files = folder.dataFiles
            except Exception:
                files = None
            if files is not None:
                for file_index in range(files.count):
                    try:
                        data_file = files.item(file_index)
                        ext = (str(getattr(data_file, 'fileExtension', '') or '')).strip('.').lower()
                        if ext != 'f3d':
                            continue
                        _remember_data_file(data_file)
                        ver = ''
                        try:
                            ver = str(data_file.versionNumber)
                        except Exception:
                            pass
                        out.append(
                            {
                                'id': data_file.id,
                                'name': getattr(data_file, 'name', '') or 'Untitled',
                                'project': project_name,
                                'folder': getattr(folder, 'name', '') or '',
                                'version': ver,
                                'updated': _data_file_timestamp(data_file),
                                'created': _data_file_created_timestamp(data_file),
                            }
                        )
                    except Exception:
                        continue
            if depth < 3:
                try:
                    subfolders = folder.dataFolders
                    for sub_index in range(subfolders.count):
                        queue.append((subfolders.item(sub_index), depth + 1))
                except Exception:
                    pass
            try:
                adsk.doEvents()
            except Exception:
                pass
        if truncated:
            break
    return out, truncated


_data_file_cache = {}


def _remember_data_file(data_file):
    try:
        file_id = getattr(data_file, 'id', None)
        if file_id:
            _data_file_cache[file_id] = data_file
    except Exception:
        pass


def open_document_for(design_id):
    document, _opened_by_us = _open_document_with_flag(design_id)
    return document


def _open_document_with_flag(design_id):
    """Return (document, opened_by_us). `open:<name>` or `file:<data file id>`."""
    app = adsk.core.Application.get()
    documents = app.documents
    raw = (design_id or '').strip()
    if raw.startswith('open:') or raw.startswith('file:'):
        prefix, _, key = raw.partition(':')
    else:
        prefix, key = ('file', raw) if raw else ('open', '')

    for index in range(documents.count):
        document = documents.item(index)
        if prefix == 'open':
            if (document.name or 'Untitled') == key:
                return document, False
            continue
        try:
            if document.dataFile and document.dataFile.id == key:
                return document, False
        except Exception:
            continue

    if prefix == 'open':
        raise RuntimeError(
            '"%s" is not open in Fusion any more. Open it, or refresh the design list.' % key
        )

    data_file = _find_data_file(key)
    if data_file is None:
        raise RuntimeError('That design is no longer in the Fusion data panel. Refresh/rescan the hub.')

    # Opening a cloud design from an add-in is the fiddly corner of this API.
    # It works where Documents exposes an opener; otherwise Fusion wants the design open.
    # Avoid adsk.doEvents() here: re-entering Fusion's event loop inside CustomEventHandler
    # while graphics/cloud state finishes initializing can deadlock Fusion's UI thread.
    last_open_err = None
    for name in ('open', 'openDataFile'):
        opener = getattr(documents, name, None)
        if callable(opener):
            try:
                opened = opener(data_file)
                if opened:
                    return opened, True
            except Exception as err:
                last_open_err = str(err) or err.__class__.__name__
    if last_open_err:
        raise RuntimeError('Fusion could not open "%s": %s' % (data_file.name, last_open_err))
    raise RuntimeError(
        'Open "%s" in Fusion first, then try again. Fusion does not let an add-in open it while the model workspace is closed.'
        % data_file.name
    )


def _find_data_file(data_file_id, max_folders=5000, max_depth=20):
    cached = _data_file_cache.get(data_file_id)
    if cached is not None:
        try:
            if getattr(cached, 'id', None) == data_file_id:
                return cached
        except Exception:
            _data_file_cache.pop(data_file_id, None)

    app = adsk.core.Application.get()
    try:
        finder = getattr(app.data, 'findFileById', None)
        if callable(finder):
            found = finder(data_file_id)
            if found is not None:
                _remember_data_file(found)
                return found
    except Exception:
        pass

    project_entries, _hubs = _iter_all_data_projects()
    for p_entry in project_entries:
        project = p_entry['project']
        try:
            queue = [(project.rootFolder, 0)]
        except Exception:
            continue
        visited = 0
        while queue and visited < max_folders:
            folder, depth = queue.pop(0)
            visited += 1
            try:
                files = folder.dataFiles
            except Exception:
                files = None
            if files is not None:
                for file_index in range(files.count):
                    try:
                        candidate = files.item(file_index)
                        _remember_data_file(candidate)
                        if candidate.id == data_file_id:
                            return candidate
                    except Exception:
                        continue
            if depth < max_depth:
                try:
                    subfolders = folder.dataFolders
                    for sub_index in range(subfolders.count):
                        queue.append((subfolders.item(sub_index), depth + 1))
                except Exception:
                    pass
    return None


# --- local Fusion library (~/kerno-fusion-library or custom folder) ---
def _bridge_config_path():
    # Shared across FusionKernoBridge and Kerno's local dev server so both always read the same chosen folder.
    return os.path.join(os.path.expanduser('~'), '.kerno-fusion-library.json')


def _load_bridge_config():
    for path in (_bridge_config_path(), os.path.join(_here(), 'config.json')):
        try:
            with open(path, 'r', encoding='utf-8') as handle:
                data = json.load(handle)
            if isinstance(data, dict):
                return data
        except Exception:
            continue
    return {}


def _save_bridge_config(data):
    _atomic_write_json(_bridge_config_path(), data)


def _library_dir():
    override = os.environ.get('KERNO_FUSION_LIBRARY_DIR')
    if override:
        return os.path.abspath(override)
    cfg_dir = (_load_bridge_config().get('libraryDir') or '').strip()
    if cfg_dir:
        return os.path.abspath(os.path.expanduser(cfg_dir))
    home = os.path.expanduser('~')
    # Always default to ~/kerno-fusion-library so any older gcad-fusion-library backup stays untouched.
    return os.path.join(home, 'kerno-fusion-library')


def _library_index_path():
    return os.path.join(_library_dir(), 'library.json')


def _library_designs_dir():
    return os.path.join(_library_dir(), 'designs')


def _is_safe_library_key(key):
    if not key or not isinstance(key, str):
        return False
    if key in ('.', '..') or '/' in key or '\\' in key or '\x00' in key or '..' in key:
        return False
    if len(key) > 160:
        return False
    return bool(re.match(r'^[^<>:"/\\|?*\x00-\x1f]+$', key))


def _sanitize_friendly_name(name):
    raw = (name or '').strip()
    if not raw:
        return ''
    # Strip Windows/macOS illegal filename chars and collapse whitespace.
    clean = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', ' ', raw)
    clean = re.sub(r'\s+', ' ', clean).strip(' .')
    # Avoid reserved Windows device names.
    if clean.upper() in ('CON', 'PRN', 'AUX', 'NUL') or re.match(r'^(COM|LPT)[1-9]$', clean.upper()):
        clean = '%s_' % clean
    return clean[:64].rstrip(' .')


def _find_existing_key(existing_designs, canonical_id):
    if not isinstance(existing_designs, dict) or not canonical_id:
        return None
    for existing_key, entry in existing_designs.items():
        if isinstance(entry, dict) and entry.get('designId') == canonical_id:
            return existing_key
    return None


def library_key(design_id, name=None, existing_designs=None):
    raw = normalize_design_id(design_id) or (design_id or 'design').strip()
    existing = _find_existing_key(existing_designs, raw)
    if existing and _is_safe_library_key(existing):
        return existing
    digest = hashlib.sha1(raw.encode('utf-8')).hexdigest()[:8]
    friendly = _sanitize_friendly_name(name)
    if friendly:
        return '%s [%s]' % (friendly, digest)
    clean = re.sub(r'[^A-Za-z0-9._-]+', '_', raw).strip('._-')[:48] or 'design'
    return '%s [%s]' % (clean, digest)


def normalize_design_id(design_id):
    raw = (design_id or '').strip()
    if raw.startswith('open:') or raw.startswith('file:'):
        return raw
    return 'file:%s' % raw if raw else ''


def _atomic_write_bytes(path, raw_bytes):
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = '%s.tmp.%s' % (path, uuid.uuid4().hex[:8])
    try:
        with open(tmp, 'wb') as handle:
            handle.write(raw_bytes)
        last_err = None
        # Windows / OneDrive / Defender frequently hold a brief read handle on
        # newly written or existing files (WinError 5 Access is denied / WinError 32
        # sharing violation). Retry os.replace with short backoff before falling back.
        for attempt in range(12):
            try:
                os.replace(tmp, path)
                return
            except (PermissionError, OSError) as err:
                last_err = err
                time.sleep(min(0.3, 0.05 * (attempt + 1)))
        # Fallback: direct overwrite when OneDrive blocks rename-replace on the target.
        for attempt in range(5):
            try:
                with open(path, 'wb') as handle:
                    handle.write(raw_bytes)
                return
            except (PermissionError, OSError) as err:
                last_err = err
                time.sleep(0.1 * (attempt + 1))
        if last_err is not None:
            raise last_err
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except Exception:
                pass


def _atomic_write_json(path, payload):
    _atomic_write_bytes(path, json.dumps(payload, indent=2).encode('utf-8'))


def _read_json_file(path, default=None):
    try:
        if os.path.exists(path):
            with open(path, 'r', encoding='utf-8') as handle:
                return json.load(handle)
    except Exception:
        pass
    return default


def _recompute_library_stats(lib):
    designs = lib.get('designs') or {}
    total_bytes = 0
    exported_count = 0
    step_count = 0
    manifest_count = 0
    dump_count = 0
    thumb_count = 0
    for entry in designs.values():
        entry_total = int(entry.get('totalBytes') or 0)
        total_bytes += entry_total
        files = entry.get('files') or {}
        if files.get('model.step'):
            step_count += 1
        if files.get('manifest.json'):
            manifest_count += 1
        if files.get('dump.json'):
            dump_count += 1
        if files.get('thumb.png'):
            thumb_count += 1
        if any(k != 'meta.json' for k in files.keys()):
            exported_count += 1
    lib['totalBytes'] = total_bytes
    lib['designCount'] = len(designs)
    lib['exportedCount'] = exported_count
    lib['stepCount'] = step_count
    lib['manifestCount'] = manifest_count
    lib['dumpCount'] = dump_count
    lib['thumbCount'] = thumb_count
    lib['libraryDir'] = _library_dir()
    lib['version'] = 2
    return lib


def _load_library_index():
    lib = _read_json_file(_library_index_path())
    if not isinstance(lib, dict):
        lib = {'version': 1, 'designs': {}, 'lastScanAt': None, 'updatedAt': None}
    if not isinstance(lib.get('designs'), dict):
        lib['designs'] = {}
    designs_dir = _library_designs_dir()
    healed = False
    if os.path.isdir(designs_dir):
        for key, entry in list(lib['designs'].items()):
            if not isinstance(entry, dict) or entry.get('hasStep'):
                continue
            step_file = os.path.join(designs_dir, str(key), 'model.step')
            if os.path.isfile(step_file) and os.path.getsize(step_file) > 0:
                meta = _read_json_file(os.path.join(designs_dir, str(key), 'meta.json'), default={})
                if not isinstance(meta, dict):
                    meta = {}
                lib['designs'][key] = _sync_meta_and_entry(str(key), {**entry, **meta})
                healed = True
    res = _recompute_library_stats(lib)
    if healed:
        try:
            _atomic_write_json(_library_index_path(), res)
        except Exception:
            pass
    return res


def _save_library_index(lib):
    lib['updatedAt'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    _recompute_library_stats(lib)
    _atomic_write_json(_library_index_path(), lib)
    return lib


def _scan_design_files(key):
    folder = os.path.join(_library_designs_dir(), key)
    files = {}
    total = 0
    if not os.path.isdir(folder):
        return files, 0
    for filename, mime in LIBRARY_ALLOWED_FILES.items():
        fpath = os.path.join(folder, filename)
        if os.path.isfile(fpath):
            size = int(os.path.getsize(fpath))
            files[filename] = {
                'filename': filename,
                'size': size,
                'mime': mime,
                'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(os.path.getmtime(fpath))),
            }
            total += size
    return files, total


def _sync_meta_and_entry(key, meta):
    """Write meta.json, measure all files including meta.json itself, and return summary entry."""
    folder = os.path.join(_library_designs_dir(), key)
    os.makedirs(folder, exist_ok=True)
    meta_path = os.path.join(folder, 'meta.json')

    meta['key'] = key
    _atomic_write_json(meta_path, meta)
    files, total = _scan_design_files(key)
    meta['files'] = files
    meta['totalBytes'] = total
    _atomic_write_json(meta_path, meta)
    # Re-measure once after adding file map so meta.json byte count is exact.
    files, total = _scan_design_files(key)
    meta['files'] = files
    meta['totalBytes'] = total
    _atomic_write_json(meta_path, meta)
    files, total = _scan_design_files(key)

    exported_ver = meta.get('exportedVersion') or ''
    cur_ver = meta.get('version') or ''
    exported_upd = meta.get('exportedUpdated') or ''
    cur_upd = meta.get('updated') or ''
    has_step = 'model.step' in files
    has_dump = 'dump.json' in files
    has_manifest = 'manifest.json' in files
    dump_ver = int(meta.get('dumpVersion') or 0) if isinstance(meta.get('dumpVersion'), (int, float)) else 0
    schema_outdated = bool((has_dump or has_manifest) and dump_ver < DUMP_VERSION)
    needs_update = bool(
        schema_outdated
        or (
            has_step and (
                (exported_ver and cur_ver and str(exported_ver) != str(cur_ver))
                or (exported_upd and cur_upd and str(exported_upd) > str(cur_upd))
            )
        )
    )

    folder_segments = meta.get('folderSegments')
    if not isinstance(folder_segments, list):
        fp = (meta.get('folderPath') or meta.get('folder') or '').strip()
        folder_segments = [seg.strip() for seg in fp.split('/') if seg.strip()] if fp else []

    return {
        'key': key,
        'designId': meta.get('designId', ''),
        'name': meta.get('name', 'Untitled'),
        'hub': meta.get('hub', ''),
        'project': meta.get('project', ''),
        'folder': meta.get('folder', ''),
        'folderPath': meta.get('folderPath', ''),
        'folderSegments': folder_segments,
        'version': cur_ver,
        'exportedVersion': exported_ver,
        'updated': cur_upd,
        'exportedUpdated': exported_upd,
        'created': meta.get('created', ''),
        'isOpen': bool(meta.get('isOpen', False)),
        'exportedAt': meta.get('exportedAt'),
        'manifestAt': meta.get('manifestAt'),
        'dumpAt': meta.get('dumpAt'),
        'dumpVersion': meta.get('dumpVersion'),
        'allBodiesExported': bool(meta.get('allBodiesExported', False)),
        'needsUpdate': needs_update,
        'bodyCount': meta.get('bodyCount', 0),
        'solidBodyCount': meta.get('solidBodyCount', 0),
        'sketchCount': meta.get('sketchCount', 0),
        'featureCount': meta.get('featureCount', 0),
        'timelineCount': meta.get('timelineCount', 0),
        'sizeMm': meta.get('sizeMm'),
        'fileSizeBytes': meta.get('fileSizeBytes', 0),
        'componentCount': meta.get('componentCount', 0),
        'occurrenceCount': meta.get('occurrenceCount', 0),
        'parameterCount': len(meta.get('parameters') or []),
        'files': files,
        'stepBytes': (files.get('model.step') or {}).get('size', 0),
        'metaBytes': (files.get('meta.json') or {}).get('size', 0) + (files.get('manifest.json') or {}).get('size', 0) + (files.get('dump.json') or {}).get('size', 0),
        'totalBytes': total,
        'hasStep': 'model.step' in files,
        'hasManifest': 'manifest.json' in files,
        'hasDump': 'dump.json' in files,
        'hasThumb': 'thumb.png' in files,
        'hasPreviewMesh': 'preview.gmesh' in files,
        'lastError': meta.get('lastError') or None,
        'warnings': meta.get('warnings') or [],
    }


def _extract_design_info(document, design):
    root = design.rootComponent
    bodies = []
    sketch_count = 0
    component_count = 0

    try:
        all_comps = getattr(design, 'allComponents', None)
        comp_items = [all_comps.item(i) for i in range(all_comps.count)] if all_comps is not None else [root]
    except Exception:
        comp_items = [root]

    component_count = len(comp_items)
    mesh_body_count = 0
    for comp in comp_items:
        try:
            sketches = comp.sketches
            sketch_count += int(sketches.count)
        except Exception:
            pass
        try:
            rep_bodies = comp.bRepBodies
        except Exception:
            rep_bodies = None
        if rep_bodies is not None:
            for idx in range(rep_bodies.count):
                if len(bodies) >= 1000:
                    break
                body = rep_bodies.item(idx)
                try:
                    face_count = int(body.faces.count)
                except Exception:
                    face_count = 0
                try:
                    edge_count = int(body.edges.count)
                except Exception:
                    edge_count = 0
                b_info = {
                    'name': getattr(body, 'name', '') or ('Body %d' % (len(bodies) + 1)),
                    'component': getattr(comp, 'name', '') or 'Root',
                    'visible': bool(getattr(body, 'isVisible', True)),
                    'isSolid': bool(getattr(body, 'isSolid', True)),
                    'faceCount': face_count,
                    'edgeCount': edge_count,
                }
                # Dense Mesh-to-BRep bodies (e.g. 5k-25k faces) make Fusion integrate numerically
                # for a long time during body.volume / body.area on the UI thread; skip above 2500 faces.
                if face_count <= 2500:
                    try:
                        b_info['volumeMm3'] = round(float(body.volume) * 1000.0, 4)
                    except Exception:
                        pass
                    try:
                        b_info['areaMm2'] = round(float(body.area) * 100.0, 4)
                    except Exception:
                        pass
                try:
                    bb = body.boundingBox
                    if bb is not None and bb.minPoint is not None and bb.maxPoint is not None:
                        pmin = point_mm(bb.minPoint)
                        pmax = point_mm(bb.maxPoint)
                        b_info['bboxMm'] = {
                            'min': pmin,
                            'max': pmax,
                            'size': [round(pmax[i] - pmin[i], 4) for i in range(3)],
                        }
                except Exception:
                    pass
                bodies.append(b_info)

        try:
            mesh_bodies = getattr(comp, 'meshBodies', None)
        except Exception:
            mesh_bodies = None
        if mesh_bodies is not None:
            for idx in range(mesh_bodies.count):
                if len(bodies) >= 1000:
                    break
                m_body = mesh_bodies.item(idx)
                mesh_body_count += 1
                tri_count = 0
                try:
                    poly = getattr(m_body, 'displayMesh', None) or getattr(m_body, 'mesh', None)
                    if poly is not None:
                        tri_count = int(getattr(poly, 'triangleCount', 0) or 0)
                except Exception:
                    tri_count = 0
                m_info = {
                    'name': getattr(m_body, 'name', '') or ('MeshBody %d' % mesh_body_count),
                    'component': getattr(comp, 'name', '') or 'Root',
                    'visible': bool(getattr(m_body, 'isVisible', getattr(m_body, 'isLightBulbOn', True))),
                    'isSolid': False,
                    'isMesh': True,
                    'faceCount': tri_count,
                    'edgeCount': 0,
                }
                try:
                    bb = m_body.boundingBox
                    if bb is not None and bb.minPoint is not None and bb.maxPoint is not None:
                        pmin = point_mm(bb.minPoint)
                        pmax = point_mm(bb.maxPoint)
                        m_info['bboxMm'] = {
                            'min': pmin,
                            'max': pmax,
                            'size': [round(pmax[i] - pmin[i], 4) for i in range(3)],
                        }
                except Exception:
                    pass
                bodies.append(m_info)

    parameters = []
    try:
        user_params = design.userParameters
        for index in range(user_params.count):
            param = user_params.item(index)
            parameters.append(
                {
                    'name': param.name,
                    'expression': param.expression,
                    'unit': param.unit or '',
                    **({'value': round(float(param.value), 6)} if hasattr(param, 'value') and param.value is not None else {}),
                    **({'comment': param.comment} if getattr(param, 'comment', '') else {}),
                }
            )
    except Exception:
        pass

    feature_count = 0
    timeline_count = 0
    occurrence_count = 0
    try:
        feature_count = int(root.features.count)
    except Exception:
        pass
    try:
        timeline_count = int(design.timeline.count)
    except Exception:
        pass
    try:
        occurrence_count = int(root.allOccurrences.count)
    except Exception:
        pass

    data_file = None
    try:
        data_file = document.dataFile
    except Exception:
        data_file = None

    size_mm = None
    try:
        min_x = min_y = min_z = float('inf')
        max_x = max_y = max_z = float('-inf')
        for b in bodies:
            bb = b.get('bbox')
            if isinstance(bb, (list, tuple)) and len(bb) == 6:
                min_x = min(min_x, float(bb[0]))
                min_y = min(min_y, float(bb[1]))
                min_z = min(min_z, float(bb[2]))
                max_x = max(max_x, float(bb[3]))
                max_y = max(max_y, float(bb[4]))
                max_z = max(max_z, float(bb[5]))
        if min_x < max_x or min_y < max_y or min_z < max_z:
            size_mm = [round(max_x - min_x, 1), round(max_y - min_y, 1), round(max_z - min_z, 1)]
    except Exception:
        size_mm = None

    info = {
        'name': document.name or 'Untitled',
        'bodies': bodies,
        'bodyCount': len(bodies),
        'solidBodyCount': sum(1 for b in bodies if b.get('isSolid', True) and not b.get('isMesh')),
        'meshBodyCount': mesh_body_count,
        'parameters': parameters,
        'sketchCount': sketch_count,
        'featureCount': feature_count,
        'timelineCount': timeline_count,
        'componentCount': component_count,
        'occurrenceCount': occurrence_count,
        'sizeMm': size_mm,
    }
    if data_file is not None:
        try:
            info['version'] = str(data_file.versionNumber)
        except Exception:
            pass
        try:
            info['project'] = data_file.parentProject.name
        except Exception:
            pass
        try:
            info['folder'] = data_file.parentFolder.name
        except Exception:
            pass
        try:
            info['updated'] = _data_file_timestamp(data_file)
        except Exception:
            pass
        try:
            info['created'] = _data_file_created_timestamp(data_file)
        except Exception:
            pass
    return info


def _unhide_all_for_export(design, root):
    """Temporarily turn every body, bodies folder, and occurrence light bulb ON so
    STEP/IGES/etc. export includes ALL bodies (even hidden ones), returning a restore callback."""
    saved = []

    def remember_and_enable(obj, attr):
        try:
            cur = getattr(obj, attr)
            if cur is False:
                setattr(obj, attr, True)
                saved.append((obj, attr, cur))
        except Exception:
            pass

    try:
        all_comps = getattr(design, 'allComponents', None)
        comp_items = [all_comps.item(i) for i in range(all_comps.count)] if all_comps is not None else [root]
    except Exception:
        comp_items = [root]

    for comp in comp_items:
        remember_and_enable(comp, 'isBodiesFolderLightBulbOn')
        try:
            rep_bodies = comp.bRepBodies
            for idx in range(rep_bodies.count):
                remember_and_enable(rep_bodies.item(idx), 'isLightBulbOn')
        except Exception:
            pass
        try:
            mesh_bodies = getattr(comp, 'meshBodies', None)
            if mesh_bodies is not None:
                for idx in range(mesh_bodies.count):
                    remember_and_enable(mesh_bodies.item(idx), 'isLightBulbOn')
        except Exception:
            pass

    try:
        occs = root.allOccurrences
        for idx in range(occs.count):
            remember_and_enable(occs.item(idx), 'isLightBulbOn')
    except Exception:
        pass

    def restore():
        for obj, attr, prev_val in reversed(saved):
            try:
                setattr(obj, attr, prev_val)
            except Exception:
                pass

    return restore


def _export_design_format(design, root, fmt, out_path):
    em = getattr(design, 'exportManager', None)
    if em is None:
        raise RuntimeError('Fusion ExportManager is unavailable on this design.')

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    if fmt == 'step':
        opts = em.createSTEPExportOptions(out_path)
    elif fmt == 'f3d':
        opts = em.createFusionArchiveExportOptions(out_path)
    elif fmt == 'stl':
        opts = em.createSTLExportOptions(root, out_path)
        try:
            opts.meshRefinement = adsk.fusion.MeshRefinementSettings.MeshRefinementMedium
        except Exception:
            pass
        try:
            opts.isBinaryFormat = True
        except Exception:
            pass
    elif fmt == 'iges':
        opts = em.createIGESExportOptions(out_path)
    elif fmt == 'sat':
        opts = em.createSATExportOptions(out_path)
    elif fmt == 'smt':
        opts = em.createSMTExportOptions(out_path)
    else:
        raise RuntimeError('Unknown export format "%s".' % fmt)

    ok = em.execute(opts)
    if ok is False:
        raise RuntimeError('Fusion declined %s export (possibly no solid geometry).' % fmt.upper())
    if not os.path.isfile(out_path) or os.path.getsize(out_path) == 0:
        raise RuntimeError('%s export did not write a non-empty file.' % fmt.upper())


_scan_sessions = {}


def _library_scan_init_on_main(scan_id):
    """Initialize BFS folder queue across every Hub + Project in Fusion."""
    app = adsk.core.Application.get()
    project_entries, hub_count = _iter_all_data_projects()
    queue = []
    seen_folder_ids = set()

    for p_entry in project_entries:
        proj = p_entry['project']
        pname = p_entry['name']
        hub_name = p_entry['hub']
        display_proj = ('%s / %s' % (hub_name, pname)) if (hub_count > 1 and hub_name and hub_name != pname) else pname
        try:
            rf = proj.rootFolder
        except Exception as err:
            _log_line('rootFolder failed for %s: %s' % (display_proj, err))
            rf = None
        if rf is None:
            continue
        rf_id = getattr(rf, 'id', None)
        if rf_id:
            if rf_id in seen_folder_ids:
                continue
            seen_folder_ids.add(rf_id)
        rf_name = ''
        try:
            rf_name = getattr(rf, 'name', '') or pname
        except Exception:
            rf_name = pname
        queue.append((rf, 0, hub_name, display_proj, rf_name, [rf_name] if rf_name else []))

    # Also check activeFolder if not already under rootFolder
    try:
        active_folder = getattr(getattr(app, 'data', None), 'activeFolder', None)
        if active_folder is not None:
            af_id = getattr(active_folder, 'id', None)
            if not af_id or af_id not in seen_folder_ids:
                if af_id:
                    seen_folder_ids.add(af_id)
                af_proj = ''
                try:
                    af_proj = active_folder.parentProject.name
                except Exception:
                    af_proj = 'Active Folder'
                af_name = getattr(active_folder, 'name', '') or af_proj
                queue.append((active_folder, 0, '', af_proj, af_name, [af_name] if af_name else []))
    except Exception:
        pass

    _scan_sessions[scan_id] = {
        'queue': queue,
        'seen_folders': seen_folder_ids,
        'extensions': set(),
        'errors': [],
    }
    _log_line('library scan %s init: hubs=%d projects=%d rootQueues=%d' % (
        scan_id, hub_count, len(project_entries), len(queue)
    ))
    return {
        'hubsCount': hub_count,
        'projectsCount': len(project_entries),
        'queuedFolders': len(queue),
    }


def _library_scan_step_on_main(scan_id, batch_folders=8, max_depth=50, max_folders=50000):
    session = _scan_sessions.get(scan_id)
    if session is None:
        return {'done': True, 'items': [], 'visited': 0, 'queued': 0, 'currentProject': '', 'currentFolder': '', 'errors': []}

    queue = session['queue']
    seen_folders = session['seen_folders']
    seen_exts = session['extensions']
    visited = 0
    items = []
    step_errors = []
    cur_proj = ''
    cur_folder = ''

    while queue and visited < batch_folders:
        folder, depth, hub_name, proj_name, folder_path, folder_segments = queue.pop(0)
        visited += 1
        cur_proj = proj_name
        cur_folder = folder_path
        folder_name = ''
        try:
            folder_name = getattr(folder, 'name', '') or ''
        except Exception:
            folder_name = ''

        try:
            files = folder.dataFiles
        except Exception as err:
            files = None
            msg = 'dataFiles error in "%s": %s' % (folder_path, err)
            step_errors.append(msg)
            _log_line(msg)

        if files is not None:
            try:
                file_count = int(files.count)
            except Exception:
                file_count = 0
            for file_index in range(file_count):
                try:
                    data_file = files.item(file_index)
                except Exception as err:
                    step_errors.append('dataFiles.item(%d) failed in "%s": %s' % (file_index, folder_path, err))
                    continue

                ext_raw = ''
                try:
                    ext_raw = str(getattr(data_file, 'fileExtension', '') or '').strip().lower()
                except Exception:
                    ext_raw = ''
                ext = ext_raw.lstrip('.')
                if ext and ext not in seen_exts:
                    seen_exts.add(ext)
                if ext not in ('f3d', 'fusiondesign'):
                    continue

                try:
                    file_id = data_file.id
                except Exception as err:
                    step_errors.append('dataFile without id in "%s": %s' % (folder_path, err))
                    continue

                _remember_data_file(data_file)
                try:
                    name = getattr(data_file, 'name', '') or 'Untitled'
                except Exception:
                    name = 'Untitled'
                try:
                    ver = str(data_file.versionNumber)
                except Exception:
                    ver = ''
                updated = _data_file_timestamp(data_file)
                created = _data_file_created_timestamp(data_file)

                actual_proj = proj_name
                try:
                    if not actual_proj and getattr(data_file, 'parentProject', None):
                        actual_proj = data_file.parentProject.name or ''
                except Exception:
                    pass

                file_size_bytes = 0
                try:
                    raw_sz = getattr(data_file, 'fileSize', None)
                    if raw_sz is None:
                        raw_sz = getattr(data_file, 'size', None)
                    if raw_sz is not None:
                        file_size_bytes = int(raw_sz)
                except Exception:
                    file_size_bytes = 0

                items.append(
                    {
                        'designId': 'file:%s' % file_id,
                        'rawId': file_id,
                        'name': name,
                        'hub': hub_name,
                        'project': actual_proj,
                        'folder': folder_name,
                        'folderPath': folder_path,
                        'folderSegments': list(folder_segments),
                        'version': ver,
                        'updated': updated,
                        'created': created,
                        'fileSizeBytes': file_size_bytes,
                        'isOpen': False,
                    }
                )

        if depth < max_depth and len(seen_folders) < max_folders:
            try:
                subfolders = folder.dataFolders
                sub_count = int(subfolders.count) if subfolders is not None else 0
            except Exception as err:
                subfolders = None
                sub_count = 0
                msg = 'dataFolders error in "%s": %s' % (folder_path, err)
                step_errors.append(msg)
                _log_line(msg)

            for sub_index in range(sub_count):
                try:
                    sub = subfolders.item(sub_index)
                    sub_id = getattr(sub, 'id', None)
                    if sub_id:
                        if sub_id in seen_folders:
                            continue
                        seen_folders.add(sub_id)
                    sub_name = getattr(sub, 'name', '') or ''
                    sub_path = '%s / %s' % (folder_path, sub_name) if folder_path else sub_name
                    sub_segments = list(folder_segments) + ([sub_name] if sub_name else [])
                    queue.append((sub, depth + 1, hub_name, proj_name, sub_path, sub_segments))
                except Exception as err:
                    step_errors.append('subfolder(%d) failed in "%s": %s' % (sub_index, folder_path, err))

        try:
            adsk.doEvents()
        except Exception:
            pass

    done = len(queue) == 0
    if done:
        _log_line('library scan %s finished: extensions=%s errors=%d' % (
            scan_id, sorted(seen_exts), len(step_errors)
        ))
        _scan_sessions.pop(scan_id, None)

    return {
        'done': done,
        'items': items,
        'visited': visited,
        'queued': len(queue),
        'currentProject': cur_proj,
        'currentFolder': cur_folder,
        'errors': step_errors,
    }


def _library_scan_cleanup(scan_id):
    _scan_sessions.pop(scan_id, None)


def _pack_polygon_mesh(mesh, bbox_vals):
    import struct
    import sys
    from array import array

    coords = getattr(mesh, 'nodeCoordinatesAsFloat', None)
    norms = getattr(mesh, 'normalVectorsAsFloat', None)
    idxs = getattr(mesh, 'nodeIndices', None)
    if idxs is None:
        idxs = getattr(mesh, 'triangleNodeIndices', None)
    v_count = len(coords) // 3 if coords else 0
    i_count = len(idxs) if idxs else 0
    if v_count <= 0 or i_count <= 0:
        return None
    coord_arr = array('f', (float(c) * 10.0 for c in coords[: v_count * 3]))
    if norms and len(norms) >= v_count * 3:
        norm_arr = array('f', (float(n) for n in norms[: v_count * 3]))
    else:
        norm_arr = array('f', [0.0]) * (v_count * 3)
    idx_arr = array('I', (int(k) for k in idxs[:i_count]))
    if sys.byteorder != 'little':
        coord_arr.byteswap()
        norm_arr.byteswap()
        idx_arr.byteswap()
    return (
        struct.pack('<B3x6fII', 1, *bbox_vals, 1, 0)
        + struct.pack('<II', v_count, i_count)
        + coord_arr.tobytes()
        + norm_arr.tobytes()
        + idx_arr.tobytes()
    )


def _encode_fusion_preview_mesh(design, root, tag):
    """Extract Fusion's pre-computed display triangle meshes (cm -> mm) into compact binary GMESH01."""
    import struct

    try:
        all_comps = getattr(design, 'allComponents', None)
        comp_items = [all_comps.item(i) for i in range(all_comps.count)] if all_comps is not None else [root]
    except Exception:
        comp_items = [root]

    body_blobs = []
    any_geo = False
    total_mesh_budget = 3500
    running_faces = 0

    def _bbox_of(obj):
        try:
            bb = obj.boundingBox
            if bb is not None and bb.minPoint is not None and bb.maxPoint is not None:
                return (
                    float(bb.minPoint.x) * 10.0,
                    float(bb.minPoint.y) * 10.0,
                    float(bb.minPoint.z) * 10.0,
                    float(bb.maxPoint.x) * 10.0,
                    float(bb.maxPoint.y) * 10.0,
                    float(bb.maxPoint.z) * 10.0,
                )
        except Exception:
            pass
        return (0.0, 0.0, 0.0, 0.0, 0.0, 0.0)

    for comp in comp_items:
        try:
            rep_bodies = comp.bRepBodies
        except Exception:
            rep_bodies = None
        if rep_bodies is not None:
            for idx in range(rep_bodies.count):
                if len(body_blobs) >= 1000:
                    break
                body = rep_bodies.item(idx)
                bbox_vals = _bbox_of(body)
                try:
                    face_count = int(body.faces.count)
                except Exception:
                    face_count = 0

                if face_count > 2000 or (running_faces + face_count) > total_mesh_budget:
                    body_blobs.append(struct.pack('<B3x6fII', 0, *bbox_vals, 0, 0))
                    continue
                running_faces += face_count

                mesh = None
                try:
                    mm_obj = getattr(body, 'meshManager', None)
                    if mm_obj is not None:
                        dms = getattr(mm_obj, 'displayMeshes', None)
                        if dms is not None and dms.count > 0:
                            mesh = dms.bestMesh
                        if mesh is None and face_count <= 2000:
                            mc = mm_obj.createMeshCalculator()
                            mc.surfaceTolerance = 0.05
                            mesh = mc.calculate()
                except Exception:
                    mesh = None

                packed = None
                if mesh is not None:
                    try:
                        packed = _pack_polygon_mesh(mesh, bbox_vals)
                    except Exception:
                        packed = None
                if packed is not None:
                    body_blobs.append(packed)
                    any_geo = True
                else:
                    body_blobs.append(struct.pack('<B3x6fII', 0, *bbox_vals, 0, 0))

        try:
            mesh_bodies = getattr(comp, 'meshBodies', None)
        except Exception:
            mesh_bodies = None
        if mesh_bodies is not None:
            for idx in range(mesh_bodies.count):
                if len(body_blobs) >= 1000:
                    break
                m_body = mesh_bodies.item(idx)
                bbox_vals = _bbox_of(m_body)
                poly = None
                try:
                    poly = getattr(m_body, 'displayMesh', None) or getattr(m_body, 'mesh', None)
                    tri_count = int(getattr(poly, 'triangleCount', 0) or 0) if poly is not None else 0
                except Exception:
                    poly = None
                    tri_count = 0
                if poly is not None and (tri_count > 2000 or (running_faces + tri_count) > total_mesh_budget):
                    poly = None
                else:
                    running_faces += tri_count
                packed = None
                if poly is not None:
                    try:
                        packed = _pack_polygon_mesh(poly, bbox_vals)
                    except Exception:
                        packed = None
                if packed is not None:
                    body_blobs.append(packed)
                    any_geo = True
                else:
                    body_blobs.append(struct.pack('<B3x6fII', 0, *bbox_vals, 0, 0))

    if not any_geo:
        return None

    tag_bytes = (tag or '').encode('utf-8')
    tag_padded_len = (len(tag_bytes) + 3) & ~3
    chunks = [
        b'GMESH01\x00',
        struct.pack('<IB3xI', 1, 1, len(tag_bytes)),
        tag_bytes + b'\x00' * (tag_padded_len - len(tag_bytes)),
        struct.pack('<I', len(body_blobs)),
        *body_blobs,
    ]
    return b''.join(chunks)


def _export_single_library_item_on_main(design_id, formats, walk_timeline, overwrite, seed_entry, progress_cb=None):
    def _report(pct, msg):
        if progress_cb is not None:
            try:
                progress_cb(int(max(0, min(100, pct))), str(msg))
            except Exception:
                pass
    app = adsk.core.Application.get()
    canonical_id = normalize_design_id(design_id)
    seed_name = (seed_entry or {}).get('name') or canonical_id
    seed_key = (seed_entry or {}).get('key')
    key = seed_key if _is_safe_library_key(seed_key) else library_key(canonical_id, name=seed_name)
    folder = os.path.join(_library_designs_dir(), key)
    os.makedirs(folder, exist_ok=True)
    existing_meta = _read_json_file(os.path.join(folder, 'meta.json'), default={})
    if not isinstance(existing_meta, dict):
        existing_meta = {}

    seed_name = (seed_entry or {}).get('name') or canonical_id
    document = None
    opened_by_us = False
    warnings = []
    export_errors = {}
    restore_visibility = None

    try:
        _report(5, 'Opening in Fusion…')
        _log_line('library export %s: opening' % seed_name)
        document, opened_by_us = _open_document_with_flag(canonical_id)
        design = adsk.fusion.Design.cast(document.products.itemByProductType('DesignProductType'))
        if design is None:
            raise RuntimeError('%s is not a Fusion design.' % (document.name or 'That document'))

        root = design.rootComponent
        _report(18, 'Reading bodies & parameters…')
        # Read metadata BEFORE unhiding so `visible` preserves Fusion's real hidden/shown flags.
        info = _extract_design_info(document, design)
        _log_line('library export %s: extracted %d body(s), %d mesh(es)' % (
            info.get('name') or seed_name,
            len(info.get('bodies') or []),
            int(info.get('meshBodyCount') or 0),
        ))

        brep_bodies = [b for b in (info.get('bodies') or []) if not b.get('isMesh')]
        max_single_brep_faces = max((int(b.get('faceCount') or 0) for b in brep_bodies), default=0)
        total_brep_faces = sum(int(b.get('faceCount') or 0) for b in brep_bodies)
        mesh_body_count = int(info.get('meshBodyCount') or 0)
        has_brep_bodies = len(brep_bodies) > 0

        # Export .f3d BEFORE altering body light bulbs so we never dirty/mutate a migrated
        # document right before Fusion serializes its native archive.
        # On very dense converted Mesh-to-BRep designs (>10k faces in one body or >12k total),
        # auto-F3D alongside STEP frequently deadlocks Fusion's UI thread (AppHangB1), so skip
        # unless the user explicitly requested F3D alone via "Pull .f3d".
        dense_converted_mesh = (max_single_brep_faces > 10000) or (total_brep_faces > 12000)
        ordered_formats = (['f3d'] if 'f3d' in formats else []) + [f for f in formats if f != 'f3d']

        visibility_unhidden = False
        step_path = os.path.join(folder, 'model.step')

        for fmt in ordered_formats:
            spec = LIBRARY_FORMATS.get(fmt)
            if not spec:
                continue
            out_path = os.path.join(folder, spec['filename'])
            if not overwrite and os.path.isfile(out_path) and os.path.getsize(out_path) > 0:
                continue

            if fmt == 'f3d' and dense_converted_mesh and len(formats) > 1:
                warnings.append(
                    'Skipped automatic F3D backup (%d BRep faces from converted mesh — archiving .f3d can hang Fusion; STEP exported cleanly). Use "Pull .f3d" alone to force F3D.'
                    % total_brep_faces
                )
                continue

            if fmt == 'step' and not has_brep_bodies and mesh_body_count > 0:
                warnings.append(
                    'This Fusion design contains %d Mesh body(s) and 0 solid/surface B-Rep bodies; exported STL/preview mesh instead of STEP.'
                    % mesh_body_count
                )
                if 'stl' not in ordered_formats:
                    ordered_formats.append('stl')
                continue

            if fmt != 'f3d' and not visibility_unhidden:
                restore_visibility = _unhide_all_for_export(design, root)
                root = design.rootComponent
                visibility_unhidden = True

            try:
                fmt_idx = ordered_formats.index(fmt) if fmt in ordered_formats else 0
                fmt_span = 45.0 / max(1, len(ordered_formats))
                _report(22 + fmt_idx * fmt_span, 'Exporting %s…' % fmt.upper())
                _export_design_format(design, root, fmt, out_path)
                _report(22 + (fmt_idx + 1) * fmt_span, 'Exported %s' % fmt.upper())
                _log_line('library export %s: %s done (%d bytes)' % (
                    info.get('name') or seed_name,
                    fmt,
                    os.path.getsize(out_path) if os.path.isfile(out_path) else 0,
                ))
            except Exception as fmt_err:
                msg = str(fmt_err) or fmt_err.__class__.__name__
                step_ok = ('step' in formats) and os.path.isfile(step_path) and os.path.getsize(step_path) > 0
                if fmt == 'f3d' and step_ok:
                    warnings.append('F3D backup unavailable (linked assembly or Fusion restriction): %s' % msg)
                elif fmt == 'step' and mesh_body_count > 0 and not has_brep_bodies:
                    warnings.append('STEP skipped (mesh-only design): %s' % msg)
                else:
                    export_errors[fmt] = msg
                    warnings.append('%s: %s' % (fmt.upper(), msg))
            try:
                adsk.doEvents()
            except Exception:
                pass

        # Capture a fast Fusion viewport screenshot thumbnail (thumb.png) if missing or overwriting.
        thumb_path = os.path.join(folder, 'thumb.png')
        if overwrite or not os.path.isfile(thumb_path):
            try:
                vp = app.activeViewport
                if vp is not None:
                    try:
                        vp.fit()
                    except Exception:
                        pass
                    vp.saveAsImageFile(thumb_path, 480, 320)
            except Exception:
                pass

        # Checkpoint metadata right after formats finish BEFORE timeline walk, so if a huge
        # Mesh-to-BRep timeline rollback takes very long or crashes Fusion, STEP/STL are preserved.
        now_iso = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        step_size = os.path.getsize(step_path) if os.path.isfile(step_path) else 0
        stl_path = os.path.join(folder, 'model.stl')
        stl_size = os.path.getsize(stl_path) if os.path.isfile(stl_path) else 0
        # Only claim a complete body export when geometry actually landed. Interrupted or
        # failed transfers must not look green/complete in the library UI.
        geometry_exported = step_size > 0 or stl_size > 0
        if formats:
            exported_at = now_iso if geometry_exported else existing_meta.get('exportedAt')
            exported_version = info.get('version') or (seed_entry or {}).get('version') or existing_meta.get('version') or ''
            exported_updated = info.get('updated') or (seed_entry or {}).get('updated') or existing_meta.get('updated') or ''
            all_bodies_exported = bool(geometry_exported and visibility_unhidden and 'step' in formats and step_size > 0) or (
                bool(geometry_exported) and mesh_body_count > 0 and not has_brep_bodies
            )
        else:
            exported_at = existing_meta.get('exportedAt') or (now_iso if step_size > 0 else None)
            exported_version = existing_meta.get('exportedVersion') or info.get('version') or (seed_entry or {}).get('version') or ''
            exported_updated = existing_meta.get('exportedUpdated') or info.get('updated') or (seed_entry or {}).get('updated') or ''
            all_bodies_exported = bool(existing_meta.get('allBodiesExported', False))

        checkpoint_meta = {
            **existing_meta,
            **(seed_entry or {}),
            **info,
            'key': key,
            'designId': canonical_id,
            'isOpen': bool((seed_entry or {}).get('isOpen') or (not opened_by_us)),
            'exportedAt': exported_at,
            'exportedVersion': exported_version,
            'exportedUpdated': exported_updated,
            'allBodiesExported': all_bodies_exported,
            'manifestAt': existing_meta.get('manifestAt'),
            'manifestStats': existing_meta.get('manifestStats'),
            'exportErrors': export_errors,
            'warnings': warnings,
            'lastError': ('; '.join('%s: %s' % (k.upper(), v) for k, v in export_errors.items()) if export_errors else None),
        }
        entry = _sync_meta_and_entry(key, checkpoint_meta)

        manifest_at = existing_meta.get('manifestAt')
        manifest_stats = existing_meta.get('manifestStats')
        dump_at = existing_meta.get('dumpAt')
        dump_version = existing_meta.get('dumpVersion')
        built_manifest = None
        if walk_timeline:
            manifest_path = os.path.join(folder, 'manifest.json')
            dump_path = os.path.join(folder, 'dump.json')
            need_manifest = overwrite or not os.path.isfile(manifest_path)
            need_dump = overwrite or not os.path.isfile(dump_path)
            if need_manifest and need_dump:
                try:
                    _report(72, 'Walking timeline (single pass)…')
                    complete_dump, built_manifest = build_complete_dump(
                        document,
                        seed_entry=checkpoint_meta,
                        manifest=None,
                        progress_cb=_report,
                        build_manifest_inline=True,
                    )
                    _atomic_write_json(manifest_path, built_manifest)
                    manifest_at = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
                    manifest_stats = {
                        'stepCount': len(built_manifest.get('steps') or []),
                        'warningCount': len(built_manifest.get('warnings') or []),
                    }
                    for w in (built_manifest.get('warnings') or []):
                        if w not in warnings:
                            warnings.append(w)
                    _atomic_write_json(dump_path, complete_dump)
                    dump_at = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
                    dump_version = DUMP_VERSION
                except Exception as walk_err:
                    warnings.append('Timeline walk skipped: %s' % (str(walk_err) or walk_err.__class__.__name__))
            else:
                if need_manifest:
                    try:
                        _report(72, 'Walking timeline…')
                        built_manifest = build_manifest(document, progress_cb=_report)
                        _atomic_write_json(manifest_path, built_manifest)
                        manifest_at = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
                        manifest_stats = {
                            'stepCount': len(built_manifest.get('steps') or []),
                            'warningCount': len(built_manifest.get('warnings') or []),
                        }
                        for w in (built_manifest.get('warnings') or []):
                            if w not in warnings:
                                warnings.append(w)
                    except Exception as mf_err:
                        warnings.append('Timeline walk skipped: %s' % (str(mf_err) or mf_err.__class__.__name__))
                if need_dump:
                    try:
                        _report(86, 'Building parametric dump…')
                        complete_dump = build_complete_dump(document, seed_entry=checkpoint_meta, manifest=built_manifest, progress_cb=_report)
                        _atomic_write_json(dump_path, complete_dump)
                        dump_at = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
                        dump_version = DUMP_VERSION
                    except Exception as dump_err:
                        warnings.append('Complete dump skipped: %s' % (str(dump_err) or dump_err.__class__.__name__))

        _report(96, 'Indexing library…')

        step_size = os.path.getsize(step_path) if os.path.isfile(step_path) else 0
        merged_meta = {
            **checkpoint_meta,
            'manifestAt': manifest_at,
            'manifestStats': manifest_stats,
            'dumpAt': dump_at,
            'dumpVersion': dump_version,
            'exportErrors': export_errors,
            'warnings': warnings,
            'lastError': ('; '.join('%s: %s' % (k.upper(), v) for k, v in export_errors.items()) if export_errors else None),
        }

        # Checkpoints metadata immediately so exported files on disk are always indexed cleanly.
        entry = _sync_meta_and_entry(key, merged_meta)

        total_all_faces = total_brep_faces + sum(int(b.get('faceCount') or 0) for b in (info.get('bodies') or []) if b.get('isMesh'))
        if total_all_faces <= 3500 and ((step_size > 0 and 'step' in formats) or (mesh_body_count > 0 and not has_brep_bodies)):
            preview_path = os.path.join(folder, 'preview.gmesh')
            try:
                preview_blob = _encode_fusion_preview_mesh(
                    design, root, '%s:%d' % (exported_at, step_size)
                )
                if preview_blob:
                    _atomic_write_bytes(preview_path, preview_blob)
                    entry = _sync_meta_and_entry(key, merged_meta)
            except Exception as prev_err:
                _log_line('preview mesh skipped for %s: %s' % (seed_name, prev_err))

        _log_line('library export %s: complete' % (info.get('name') or seed_name))
        return {'ok': True, 'entry': entry, 'errors': export_errors}
    finally:
        if restore_visibility is not None:
            try:
                restore_visibility()
            except Exception:
                pass
        if walk_timeline and not opened_by_us:
            try:
                _restore_on_main()
            except Exception:
                pass
        if opened_by_us and document is not None:
            try:
                document.close(False)
            except Exception:
                pass
            try:
                adsk.doEvents()
            except Exception:
                pass


# --- the bridge --------------------------------------------------------------
class _PumpHandler(adsk.core.CustomEventHandler):
    """Fusion wants an instance of this class, not a function, and a live reference."""

    def notify(self, _args):
        try:
            if _bridge is not None:
                _bridge.pump()
        except Exception:
            _log_line('pump failed:\n' + traceback.format_exc())


_pump_handler = None


class Bridge:
    def __init__(self):
        self.lock = threading.Lock()
        self.calls = []
        self.jobs = {}
        self.library_lock = threading.Lock()
        self.export_job_lock = threading.Lock()
        self.library_jobs = {}
        self.server = None
        self.thread = None
        self.alt_server = None
        self.alt_thread = None
        self.custom_event = None
        self._clients_lock = threading.Lock()
        self._client_sockets = set()
        env_port = os.environ.get('KERNO_BRIDGE_PORT') or os.environ.get('GCAD_BRIDGE_PORT')
        self.port = int(env_port or str(DEFAULT_PORT))
        self.alt_port = 8766 if (not env_port and self.port == 8765) else None
        self.token = self._token()
        self.stopping = False

    def _token(self):
        path = os.path.join(_here(), 'token.txt')
        try:
            if os.path.exists(path):
                with open(path, 'r', encoding='utf-8') as handle:
                    value = handle.read().strip()
                if value:
                    return value
        except Exception:
            pass
        value = uuid.uuid4().hex[:24]
        try:
            with open(path, 'w', encoding='utf-8') as handle:
                handle.write(value)
        except Exception:
            pass
        return value

    # main-thread marshalling ------------------------------------------------
    def start(self):
        global _pump_handler
        app = adsk.core.Application.get()
        try:
            self.custom_event = app.registerCustomEvent(PUMP_EVENT)
        except Exception:
            # A run that died after registering leaves the event behind.
            _log_line('registerCustomEvent failed; replacing the old event')
            try:
                app.unregisterCustomEvent(PUMP_EVENT)
            except Exception:
                pass
            self.custom_event = app.registerCustomEvent(PUMP_EVENT)
        _pump_handler = _PumpHandler()
        self.custom_event.add(_pump_handler)
        self.thread = threading.Thread(
            target=lambda: self._serve_on(self.port, 'server'),
            name='kerno-bridge-http',
            daemon=True,
        )
        self.thread.start()
        if self.alt_port is not None:
            self.alt_thread = threading.Thread(
                target=lambda: self._serve_on(self.alt_port, 'alt_server'),
                name='kerno-bridge-http-lib',
                daemon=True,
            )
            self.alt_thread.start()
        app.log('Kerno Bridge %s serving on http://127.0.0.1:%d' % (BRIDGE_BUILD, self.port))
        app.log('In Kerno: open My Fusion Library and connect. No token needed from localhost, LAN, or mycad.space.')

    def stop(self):
        self.stopping = True
        app = adsk.core.Application.get()
        for attr in ('server', 'alt_server'):
            srv = getattr(self, attr, None)
            if srv is not None:
                try:
                    srv.shutdown()
                    srv.server_close()
                except Exception:
                    pass
                setattr(self, attr, None)
        with self._clients_lock:
            sockets = list(self._client_sockets)
            self._client_sockets.clear()
        for sock in sockets:
            try:
                sock.shutdown(2)
            except Exception:
                pass
            try:
                sock.close()
            except Exception:
                pass
        if self.custom_event is not None:
            try:
                if _pump_handler is not None:
                    self.custom_event.remove(_pump_handler)
            except Exception:
                pass
            try:
                app.unregisterCustomEvent(PUMP_EVENT)
            except Exception:
                pass
            self.custom_event = None

    def pump(self):
        """Runs on Fusion's main thread. Executes queued API calls one at a time."""
        while True:
            with self.lock:
                if not self.calls:
                    return
                func, box, done = self.calls.pop(0)
            try:
                box['value'] = func()
            except Exception as error:
                box['error'] = str(error) or error.__class__.__name__
                try:
                    box['trace'] = traceback.format_exc()
                except Exception:
                    pass
            finally:
                done.set()

    def call(self, func, timeout=120.0):
        app = adsk.core.Application.get()
        box = {}
        done = threading.Event()
        with self.lock:
            self.calls.append((func, box, done))
        app.fireCustomEvent(PUMP_EVENT, '')
        if timeout is None:
            while not done.wait(1.0):
                if self.stopping:
                    raise RuntimeError('Fusion bridge stopped.')
        elif not done.wait(timeout):
            raise RuntimeError('Fusion did not get to this request in time. It may be busy with a command or a dialog.')
        if 'error' in box:
            raise RuntimeError(box['error'])
        return box.get('value')

    def call_async(self, func):
        """Queue work for Fusion's main thread and return at once. A job reports its own state."""
        app = adsk.core.Application.get()
        box = {}
        done = threading.Event()
        with self.lock:
            self.calls.append((func, box, done))
        app.fireCustomEvent(PUMP_EVENT, '')

    # jobs -------------------------------------------------------------------
    def new_job(self, data_file_id):
        job_id = uuid.uuid4().hex[:12]
        job = {
            'id': job_id,
            'state': 'queued',
            'step': 0,
            'total': 0,
            'message': 'Waiting for Fusion.',
            'manifest': None,
        }
        self.jobs[job_id] = job
        return job

    def run_export(self, job, data_file_id):
        """On Fusion's main thread: open the design, walk it, fill the job."""
        app = adsk.core.Application.get()
        try:
            document = open_document_for(data_file_id)
            job['state'] = 'running'
            job['message'] = 'Reading the timeline.'
            app.log('Kerno Bridge exporting %s' % (document.name or ''))
            manifest = build_manifest(document)
            job['manifest'] = manifest
            job['total'] = len(manifest['steps'])
            job['step'] = len(manifest['steps'])
            job['state'] = 'done'
            job['message'] = 'Exported %d step(s).' % len(manifest['steps'])
            app.log('Kerno Bridge exported %d step(s) from %s' % (len(manifest['steps']), document.name or ''))
        except Exception as error:
            job['state'] = 'failed'
            job['message'] = str(error) or error.__class__.__name__
            app.log('Kerno Bridge export failed: %s' % job['message'])
            try:
                app.log(traceback.format_exc())
            except Exception:
                pass
        finally:
            # Reading a feature rolls the timeline to it. Leaving it there would hide
            # most of the design from the next read, and it is not ours to leave changed.
            try:
                _restore_on_main()
            except Exception:
                _log_line('could not restore the timeline:\n' + traceback.format_exc())
        try:
            if app.activeViewport:
                app.activeViewport.refresh()
        except Exception:
            pass

    # library jobs & storage -------------------------------------------------
    def get_library_state(self):
        with self.library_lock:
            lib = _load_library_index()
            active = None
            for job in reversed(list(self.library_jobs.values())):
                if job.get('state') in ('queued', 'running'):
                    active = dict(job)
                    active.pop('library', None)
                    break
            return {'library': lib, 'activeJob': active}

    def start_library_scan(self, include_open=True, max_depth=20):
        job_id = uuid.uuid4().hex[:12]
        job = {
            'id': job_id,
            'kind': 'scan',
            'state': 'queued',
            'cancelled': False,
            'step': 0,
            'total': 0,
            'foldersVisited': 0,
            'foundCount': 0,
            'currentProject': '',
            'message': 'Starting Fusion hub scan…',
            'errors': [],
            'library': None,
        }
        self.library_jobs[job_id] = job
        thread = threading.Thread(
            target=self._run_library_scan_job,
            args=(job, bool(include_open), int(max_depth or 20)),
            name='kerno-lib-scan-' + job_id,
            daemon=True,
        )
        thread.start()
        return job

    def _run_library_scan_job(self, job, include_open, max_depth):
        scan_id = job['id']
        try:
            job['state'] = 'running'
            with self.library_lock:
                existing_designs = dict((_load_library_index().get('designs') or {}))
            discovered = {}
            if include_open:
                job['message'] = 'Scanning all Fusion hubs & projects…'
                open_docs = self.call(list_open_documents, timeout=30)
                for entry in open_docs:
                    cid = normalize_design_id(entry.get('id'))
                    ename = entry.get('name') or 'Untitled'
                    key = library_key(cid, name=ename, existing_designs=existing_designs)
                    discovered[key] = {
                        'key': key,
                        'designId': cid,
                        'name': ename,
                        'hub': entry.get('hub') or '',
                        'project': entry.get('project') or '',
                        'folder': entry.get('folder') or '',
                        'folderPath': entry.get('folder') or '',
                        'folderSegments': [s.strip() for s in (entry.get('folder') or '').split('/') if s.strip()],
                        'version': entry.get('version') or '',
                        'updated': entry.get('updated') or '',
                        'created': entry.get('created') or '',
                        'isOpen': True,
                    }

            init_info = self.call(lambda: _library_scan_init_on_main(scan_id), timeout=60)
            hubs_count = init_info.get('hubsCount', 0)
            projects_count = init_info.get('projectsCount', 0)
            queued = init_info.get('queuedFolders', 0)
            job['total'] = max(1, queued)
            depth_limit = max(int(max_depth or 50), 50)

            while not job['cancelled']:
                res = self.call(
                    lambda: _library_scan_step_on_main(scan_id, batch_folders=8, max_depth=depth_limit),
                    timeout=180,
                )
                visited = int(res.get('visited') or 0)
                queued = int(res.get('queued') or 0)
                job['foldersVisited'] += visited
                job['step'] = job['foldersVisited']
                job['total'] = max(job['foldersVisited'] + queued, 1)
                job['currentProject'] = res.get('currentProject') or job.get('currentProject') or ''
                cur_folder = res.get('currentFolder') or ''

                for err in (res.get('errors') or []):
                    job['errors'].append({'error': err})

                for item in (res.get('items') or []):
                    cid = item['designId']
                    key = library_key(cid, name=item.get('name'), existing_designs=existing_designs)
                    prev = discovered.get(key) or {}
                    discovered[key] = {
                        **item,
                        'key': key,
                        'isOpen': bool(prev.get('isOpen')),
                    }

                job['foundCount'] = len(discovered)
                job['message'] = 'Scanning %s (%d folders checked, %d queued, %d designs found)…' % (
                    cur_folder or job['currentProject'] or 'Fusion Cloud',
                    job['foldersVisited'],
                    queued,
                    len(discovered),
                )
                if res.get('done'):
                    break

            if job['cancelled']:
                try:
                    self.call(lambda: _library_scan_cleanup(scan_id), timeout=15)
                except Exception:
                    pass

            with self.library_lock:
                lib = _load_library_index()
                designs = lib['designs']
                for existing in designs.values():
                    existing['isOpen'] = False
                for key, item in discovered.items():
                    prev = designs.get(key) or {}
                    merged = {
                        'bodyCount': 0,
                        'solidBodyCount': 0,
                        'sketchCount': 0,
                        'featureCount': 0,
                        'timelineCount': 0,
                        'componentCount': 0,
                        'occurrenceCount': 0,
                        'parameterCount': 0,
                        'files': {},
                        'stepBytes': 0,
                        'metaBytes': 0,
                        'totalBytes': 0,
                        'hasStep': False,
                        'hasManifest': False,
                        'hasThumb': False,
                        'exportedAt': None,
                        'manifestAt': None,
                        'exportedVersion': '',
                        'exportedUpdated': '',
                        'allBodiesExported': False,
                        'lastError': None,
                        'warnings': [],
                        **prev,
                        **item,
                        'created': item.get('created') or prev.get('created') or '',
                        'key': key,
                    }
                    exp_ver = str(merged.get('exportedVersion') or '')
                    cur_ver = str(merged.get('version') or '')
                    exp_upd = str(merged.get('exportedUpdated') or '')
                    cur_upd = str(merged.get('updated') or '')
                    merged['needsUpdate'] = bool(
                        merged.get('hasStep') and (
                            (exp_ver and cur_ver and exp_ver != cur_ver)
                            or (exp_upd and cur_upd and cur_upd > exp_upd)
                        )
                    )
                    designs[key] = merged
                lib['lastScanAt'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
                saved = _save_library_index(lib)

            job['library'] = saved
            _log_line('library scan %s saved: designs=%d folders=%d hubs=%d projects=%d' % (
                scan_id, len(discovered), job['foldersVisited'], hubs_count, projects_count
            ))
            if job['cancelled']:
                job['state'] = 'cancelled'
                job['message'] = 'Scan stopped after finding %d design(s) across %d folder(s).' % (
                    len(discovered), job['foldersVisited']
                )
            else:
                job['state'] = 'done'
                job['message'] = 'Found %d design(s) across %d folder(s) (%d project(s), %d hub(s)).' % (
                    len(discovered), job['foldersVisited'], projects_count, hubs_count
                )
        except Exception as error:
            job['state'] = 'failed'
            job['message'] = str(error) or error.__class__.__name__
            _log_line('library scan failed:\n' + traceback.format_exc())

    def start_library_export(self, design_ids, formats=None, walk_timeline=False, overwrite=False):
        clean_ids = [normalize_design_id(d) for d in (design_ids or []) if normalize_design_id(d)]
        clean_formats = [f for f in (formats or ['step']) if f in LIBRARY_FORMATS]
        job_id = uuid.uuid4().hex[:12]
        job = {
            'id': job_id,
            'kind': 'export',
            'state': 'queued',
            'cancelled': False,
            'step': 0,
            'total': len(clean_ids),
            'completed': 0,
            'failed': 0,
            'currentDesignId': '',
            'currentName': '',
            'message': 'Starting export batch (%d design(s))…' % len(clean_ids),
            'errors': [],
            'library': None,
        }
        self.library_jobs[job_id] = job
        thread = threading.Thread(
            target=self._run_library_export_job,
            args=(job, clean_ids, clean_formats, bool(walk_timeline), bool(overwrite)),
            name='kerno-lib-export-' + job_id,
            daemon=True,
        )
        thread.start()
        return job

    def _run_library_export_job(self, job, design_ids, formats, walk_timeline, overwrite):
        try:
            job['state'] = 'running'
            job['bodiesExported'] = 0
            total = len(design_ids)
            for idx, cid in enumerate(design_ids):
                if job['cancelled']:
                    break
                with self.library_lock:
                    lib = _load_library_index()
                    designs_map = lib.get('designs') or {}
                    key = library_key(cid, existing_designs=designs_map)
                    seed = dict(designs_map.get(key) or {'key': key, 'designId': cid, 'name': cid})
                name = seed.get('name') or cid
                job['step'] = idx
                job['currentDesignId'] = cid
                job['currentName'] = name
                job['itemPercent'] = 2
                job['itemMessage'] = 'Starting…'
                job['message'] = 'Exporting %d of %d: %s' % (idx + 1, max(1, total), name)
                def _on_item_progress(pct, stage_msg, _idx=idx, _total=max(1, total), _name=name):
                    job['itemPercent'] = pct
                    job['itemMessage'] = stage_msg
                    job['message'] = 'Exporting %d of %d: %s — %s' % (_idx + 1, _total, _name, stage_msg)
                try:
                    with self.export_job_lock:
                        res = self.call(
                            lambda c=cid, fmts=list(formats), wt=walk_timeline, ow=overwrite, sd=seed, cb=_on_item_progress: _export_single_library_item_on_main(
                                c, fmts, wt, ow, sd, progress_cb=cb
                            ),
                            timeout=None,
                        )
                    job['itemPercent'] = 100
                    job['itemMessage'] = 'Done'
                    entry = res['entry']
                    with self.library_lock:
                        lib = _load_library_index()
                        lib['designs'][entry['key']] = entry
                        saved = _save_library_index(lib)
                    job['library'] = saved
                    job['completed'] += 1
                    job['bodiesExported'] += int(entry.get('bodyCount') or 0)
                    if res.get('errors'):
                        for fmt, err in res['errors'].items():
                            job['errors'].append({'key': entry['key'], 'name': name, 'format': fmt, 'error': err})
                except Exception as item_err:
                    err_msg = str(item_err) or item_err.__class__.__name__
                    job['failed'] += 1
                    job['errors'].append({'key': key, 'name': name, 'error': err_msg})
                    _log_line('library export item failed (%s): %s' % (name, err_msg))
                    with self.library_lock:
                        lib = _load_library_index()
                        prev = dict((lib.get('designs') or {}).get(key) or seed)
                        prev['lastError'] = err_msg
                        lib['designs'][key] = prev
                        job['library'] = _save_library_index(lib)
                job['step'] = idx + 1
                if not job['cancelled'] and idx + 1 < total:
                    time.sleep(0.15)

            with self.library_lock:
                job['library'] = _load_library_index()
            if job['cancelled']:
                job['state'] = 'cancelled'
                job['message'] = 'Stopped after %d/%d design(s) · %d bod%s (%d error(s)).' % (
                    job['completed'],
                    total,
                    job['bodiesExported'],
                    'y' if job['bodiesExported'] == 1 else 'ies',
                    job['failed'],
                )
            else:
                job['state'] = 'done'
                job['message'] = 'Finished %d/%d design(s) · %d total bod%s captured (%d error(s)).' % (
                    job['completed'],
                    total,
                    job['bodiesExported'],
                    'y' if job['bodiesExported'] == 1 else 'ies',
                    job['failed'],
                )
        except Exception as error:
            job['state'] = 'failed'
            job['message'] = str(error) or error.__class__.__name__
            _log_line('library export job failed:\n' + traceback.format_exc())

    def cancel_library_job(self, job_id):
        job = self.library_jobs.get(job_id)
        if not job:
            return None
        job['cancelled'] = True
        return job

    def save_library_thumbnail(self, key, png_bytes):
        if not _is_safe_library_key(key):
            raise RuntimeError('Invalid library design key.')
        with self.library_lock:
            lib = _load_library_index()
            seed = dict((lib.get('designs') or {}).get(key) or {'key': key})
            folder = os.path.join(_library_designs_dir(), key)
            os.makedirs(folder, exist_ok=True)
            _atomic_write_bytes(os.path.join(folder, 'thumb.png'), png_bytes)
            meta = _read_json_file(os.path.join(folder, 'meta.json'), default={})
            if not isinstance(meta, dict):
                meta = {}
            merged = {**seed, **meta, 'key': key}
            entry = _sync_meta_and_entry(key, merged)
            lib['designs'][key] = {**seed, **entry}
            saved = _save_library_index(lib)
            return {'ok': True, 'entry': lib['designs'][key], 'library': saved}

    def save_library_preview_mesh(self, key, mesh_bytes):
        if not _is_safe_library_key(key):
            raise RuntimeError('Invalid library design key.')
        with self.library_lock:
            lib = _load_library_index()
            seed = dict((lib.get('designs') or {}).get(key) or {'key': key})
            folder = os.path.join(_library_designs_dir(), key)
            os.makedirs(folder, exist_ok=True)
            _atomic_write_bytes(os.path.join(folder, 'preview.gmesh'), mesh_bytes)
            meta = _read_json_file(os.path.join(folder, 'meta.json'), default={})
            if not isinstance(meta, dict):
                meta = {}
            merged = {**seed, **meta, 'key': key}
            entry = _sync_meta_and_entry(key, merged)
            lib['designs'][key] = {**seed, **entry}
            saved = _save_library_index(lib)
            return {'ok': True, 'entry': lib['designs'][key], 'library': saved}

    def open_library_design(self, design_id='', key=''):
        canonical_id = normalize_design_id(design_id)
        if not canonical_id and key:
            with self.library_lock:
                lib = _load_library_index()
                entry = (lib.get('designs') or {}).get(str(key))
                if entry:
                    canonical_id = normalize_design_id(entry.get('designId') or '')
        if not canonical_id:
            raise RuntimeError('Design ID could not be resolved to open in Fusion.')

        def _open_and_activate():
            document, opened_by_us = _open_document_with_flag(canonical_id)
            try:
                document.activate()
            except Exception:
                pass
            name = getattr(document, 'name', '') or 'Untitled'
            return {
                'ok': True,
                'name': name,
                'alreadyOpen': not opened_by_us,
            }

        return self.call(_open_and_activate, timeout=900.0)

    def delete_library_designs(self, keys, keep_in_catalog=False):
        removed = []
        with self.library_lock:
            lib = _load_library_index()
            for key in (keys or []):
                k = str(key)
                if not _is_safe_library_key(k):
                    continue
                folder = os.path.join(_library_designs_dir(), k)
                if os.path.isdir(folder):
                    shutil.rmtree(folder, ignore_errors=True)
                if k in lib['designs']:
                    existing = lib['designs'][k]
                    if keep_in_catalog and isinstance(existing, dict) and existing.get('designId'):
                        existing['files'] = {}
                        existing['stepBytes'] = 0
                        existing['metaBytes'] = 0
                        existing['totalBytes'] = 0
                        existing['hasStep'] = False
                        existing['hasManifest'] = False
                        existing['hasDump'] = False
                        existing['hasThumb'] = False
                        existing['hasPreviewMesh'] = False
                        existing['exportedAt'] = None
                        existing['manifestAt'] = None
                        existing['dumpAt'] = None
                        existing['dumpVersion'] = None
                        existing['exportedVersion'] = None
                        existing['exportedUpdated'] = None
                        existing['needsUpdate'] = False
                        existing['lastError'] = None
                        existing['warnings'] = []
                    else:
                        lib['designs'].pop(k, None)
                    removed.append(k)
            saved = _save_library_index(lib)
            return {'ok': True, 'removed': removed, 'library': saved}

    # http -------------------------------------------------------------------
    def _serve(self):
        self._serve_on(self.port, 'server')

    def _serve_on(self, port, server_attr):
        bridge = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def log_message(self, fmt, *args):  # keep Fusion's log clean
                return

            def _begin(self, status=200, content_type='application/json'):
                self.close_connection = True
                self.send_response(status)
                self.send_header('Content-Type', content_type)
                self.send_header('Connection', 'close')
                self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin') or '*')
                self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Kerno-Bridge, X-Kerno-Token, X-GCAD-Bridge, X-GCAD-Token')
                # Chrome asks this of a public page reaching a private address.
                self.send_header('Access-Control-Allow-Private-Network', 'true')
                self.send_header('Cache-Control', 'no-store')

            def _send(self, payload, status=200):
                body = json.dumps(payload).encode('utf-8')
                self._begin(status)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except Exception:
                    pass

            def _send_bytes(self, raw_bytes, content_type, status=200):
                self._begin(status, content_type=content_type)
                self.send_header('Content-Length', str(len(raw_bytes)))
                self.end_headers()
                try:
                    self.wfile.write(raw_bytes)
                except Exception:
                    pass

            def _origin_allowed(self):
                """Local dev/LAN apps and mycad.space need no token. Third-party web pages do."""
                origin = (self.headers.get('Origin') or '').strip()
                if not origin or origin == 'null':
                    # No Origin header (curl/local tool) or file:// local page.
                    return True
                if origin == ALLOWED_ORIGIN or origin == 'https://www.mycad.space':
                    return True
                try:
                    parsed = urlparse(origin)
                except Exception:
                    return False
                scheme = (parsed.scheme or '').lower()
                if scheme in ('file', 'tauri', 'app', 'capacitor'):
                    return True
                if scheme not in ('http', 'https'):
                    return False
                host = (parsed.hostname or '').lower()
                if not host:
                    return False
                if host in ('localhost', '127.0.0.1', '::1', '0.0.0.0') or host.endswith('.localhost') or host.endswith('.local'):
                    return True
                if scheme == 'https' and (host == 'mycad.space' or host.endswith('.mycad.space') or host.endswith('.mycad-space.pages.dev')):
                    return True
                try:
                    ip = ipaddress.ip_address(host)
                    if ip.is_loopback or ip.is_private or ip.is_link_local:
                        return True
                except ValueError:
                    pass
                return False

            def _authorised(self):
                if self.command == 'OPTIONS':
                    return True
                if self._origin_allowed():
                    return True
                tok = self.headers.get('X-Kerno-Token') or self.headers.get('X-GCAD-Token') or ''
                return tok == bridge.token

            def do_OPTIONS(self):
                self._begin(204)
                self.end_headers()

            def do_GET(self):
                if bridge.stopping:
                    self._send({'error': 'Kerno Bridge is reloading — retry in a moment.'}, 503)
                    return
                path = self.path.split('?')[0]
                if path == '/health':
                    self._send({'ok': True, 'product': BRIDGE_NAME, 'version': '1.0', 'port': bridge.port, 'build': BRIDGE_BUILD})
                    return
                if not self._authorised():
                    self._send({'error': 'This page may not use the bridge. Kerno at mycad.space needs no token; any other page needs the token from token.txt.'}, 401)
                    return
                if path == '/designs':
                    include_hub = 'hub=1' in self.path
                    try:
                        result = bridge.call(lambda: _designs_on_main(include_hub), timeout=45)
                        self._send(result)
                    except Exception as error:
                        _log_line('designs failed: %s' % error)
                        self._send({'error': str(error)}, 500)
                    return
                if path == '/restore':
                    try:
                        self._send(bridge.call(_restore_on_main, timeout=45))
                    except Exception as error:
                        self._send({'error': str(error)}, 500)
                    return
                if path == '/probe':
                    name = ''
                    item = None
                    attr = None
                    roll = False
                    which = 0
                    if '?' in self.path:
                        for part in self.path.split('?', 1)[1].split('&'):
                            if part.startswith('name='):
                                name = part[len('name='):].replace('%20', ' ').replace('+', ' ')
                            elif part.startswith('item='):
                                item = part[len('item='):]
                            elif part == 'roll=1':
                                roll = True
                            elif part.startswith('attr='):
                                attr = part[len('attr='):]
                            elif part.startswith('index='):
                                try:
                                    which = int(part[len('index='):])
                                except Exception:
                                    index = 0
                    try:
                        self._send(bridge.call(lambda: _probe_on_main(name, item, which, attr, roll), timeout=45))
                    except Exception as error:
                        self._send({'error': str(error)}, 500)
                    return
                if path.startswith('/job/'):
                    job_id = path[len('/job/'):]
                    job = bridge.jobs.get(job_id)
                    if not job:
                        self._send({'error': 'That export job is gone.'}, 404)
                        return
                    self._send(job)
                    return
                if path == '/library':
                    try:
                        self._send(bridge.get_library_state())
                    except Exception as error:
                        self._send({'error': str(error)}, 500)
                    return
                if path.startswith('/library/job/'):
                    job_id = path[len('/library/job/'):]
                    job = bridge.library_jobs.get(job_id)
                    if not job:
                        self._send({'error': 'That library job is gone.'}, 404)
                        return
                    self._send(job)
                    return
                if path == '/library/file':
                    qs = parse_qs(self.path.split('?', 1)[1] if '?' in self.path else '')
                    key = unquote((qs.get('key') or [''])[0])
                    filename = unquote((qs.get('file') or [''])[0])
                    mime = LIBRARY_ALLOWED_FILES.get(filename)
                    if not _is_safe_library_key(key) or not mime:
                        self._send({'error': 'Invalid key or filename.'}, 400)
                        return
                    fpath = os.path.join(_library_designs_dir(), key, filename)
                    if not os.path.isfile(fpath):
                        self._send({'error': 'File not found.'}, 404)
                        return
                    try:
                        with open(fpath, 'rb') as handle:
                            raw = handle.read()
                        self._send_bytes(raw, mime, 200)
                    except Exception as error:
                        self._send({'error': str(error)}, 500)
                    return
                if path == '/walker/cmd':
                    cmds = list(getattr(bridge, 'walker_cmds', []))
                    bridge.walker_cmds = []
                    self._send({'commands': cmds})
                    return
                if path == '/walker/live':
                    snap = getattr(bridge, 'walker_live', None)
                    if snap is None:
                        wpath = os.path.join(_library_dir(), 'walker-live.json')
                        if os.path.isfile(wpath):
                            try:
                                with open(wpath, 'r', encoding='utf-8') as handle:
                                    snap = json.load(handle)
                            except Exception:
                                snap = None
                    self._send(snap if snap is not None else {'empty': True})
                    return
                self._send({'error': 'Unknown path %s.' % path}, 404)

            def do_POST(self):
                if bridge.stopping:
                    self._send({'error': 'Kerno Bridge is reloading — retry in a moment.'}, 503)
                    return
                path = self.path.split('?')[0]
                if not self._authorised():
                    self._send({'error': 'The Kerno Bridge token does not match.'}, 401)
                    return
                length = int(self.headers.get('Content-Length') or 0)
                payload = {}
                if length:
                    try:
                        payload = json.loads(self.rfile.read(length).decode('utf-8'))
                    except Exception:
                        payload = {}
                if path == '/walker/cmd':
                    if isinstance(payload, dict) and payload.get('action'):
                        if not hasattr(bridge, 'walker_cmds'):
                            bridge.walker_cmds = []
                        bridge.walker_cmds.append(payload)
                    self._send({'ok': True, 'queued': len(getattr(bridge, 'walker_cmds', []))})
                    return
                if path == '/walker/live':
                    if isinstance(payload, dict):
                        bridge.walker_live = payload
                        try:
                            os.makedirs(_library_dir(), exist_ok=True)
                            wpath = os.path.join(_library_dir(), 'walker-live.json')
                            _atomic_write_json(wpath, payload)
                        except Exception as error:
                            _log_line('walker/live write failed: %s' % error)
                    self._send({'ok': True})
                    return
                if path == '/export':
                    data_file_id = payload.get('designId')
                    if not data_file_id:
                        self._send({'error': 'No design was named.'}, 400)
                        return
                    job = bridge.new_job(data_file_id)
                    bridge.call_async(lambda: bridge.run_export(job, data_file_id))
                    self._send({'jobId': job['id']})
                    return
                if path == '/library/scan':
                    job = bridge.start_library_scan(
                        include_open=payload.get('includeOpen', True),
                        max_depth=payload.get('maxDepth', 20),
                    )
                    self._send({'jobId': job['id']})
                    return
                if path == '/library/export':
                    design_ids = payload.get('designIds') or []
                    if not design_ids:
                        self._send({'error': 'No designs were selected.'}, 400)
                        return
                    job = bridge.start_library_export(
                        design_ids=design_ids,
                        formats=payload['formats'] if ('formats' in payload and payload['formats'] is not None) else ['step'],
                        walk_timeline=bool(payload.get('walkTimeline', False)),
                        overwrite=bool(payload.get('overwrite', False)),
                    )
                    self._send({'jobId': job['id']})
                    return
                if path == '/library/cancel':
                    job = bridge.cancel_library_job(payload.get('jobId') or '')
                    if not job:
                        self._send({'error': 'That library job was not found.'}, 404)
                        return
                    self._send({'ok': True, 'job': job})
                    return
                if path == '/library/thumbnail':
                    key = payload.get('key') or ''
                    b64 = payload.get('dataBase64') or ''
                    if not key or not b64:
                        self._send({'error': 'Missing key or dataBase64.'}, 400)
                        return
                    try:
                        if ',' in b64:
                            b64 = b64.split(',', 1)[1]
                        png_bytes = base64.b64decode(b64)
                        self._send(bridge.save_library_thumbnail(key, png_bytes))
                    except Exception as error:
                        self._send({'error': str(error)}, 400)
                    return
                if path == '/library/preview-mesh':
                    key = payload.get('key') or ''
                    b64 = payload.get('dataBase64') or ''
                    if not key or not b64:
                        self._send({'error': 'Missing key or dataBase64.'}, 400)
                        return
                    try:
                        if ',' in b64:
                            b64 = b64.split(',', 1)[1]
                        mesh_bytes = base64.b64decode(b64)
                        self._send(bridge.save_library_preview_mesh(key, mesh_bytes))
                    except Exception as error:
                        self._send({'error': str(error)}, 400)
                    return
                if path == '/library/delete':
                    try:
                        self._send(
                            bridge.delete_library_designs(
                                payload.get('keys') or [],
                                keep_in_catalog=bool(payload.get('keepInCatalog')),
                            )
                        )
                    except Exception as error:
                        self._send({'error': str(error)}, 400)
                    return
                if path == '/library/open':
                    try:
                        self._send(
                            bridge.open_library_design(
                                design_id=payload.get('designId') or '',
                                key=payload.get('key') or '',
                            )
                        )
                    except Exception as error:
                        self._send({'error': str(error)}, 400)
                    return
                if path == '/library/open-folder':
                    try:
                        folder = _library_dir()
                        os.makedirs(folder, exist_ok=True)
                        if sys.platform == 'win32':
                            os.startfile(folder)
                        elif sys.platform == 'darwin':
                            subprocess.Popen(['open', folder])
                        else:
                            subprocess.Popen(['xdg-open', folder])
                        self._send({'ok': True, 'libraryDir': folder})
                    except Exception as error:
                        self._send({'error': str(error)}, 500)
                    return
                if path == '/library/set-dir':
                    try:
                        new_dir = (payload.get('libraryDir') or '').strip()
                        cfg = _load_bridge_config()
                        if new_dir:
                            resolved = os.path.abspath(os.path.expanduser(new_dir))
                            os.makedirs(resolved, exist_ok=True)
                            cfg['libraryDir'] = resolved
                        else:
                            cfg.pop('libraryDir', None)
                        _save_bridge_config(cfg)
                        folder = _library_dir()
                        os.makedirs(folder, exist_ok=True)
                        lib = _load_library_index()
                        self._send({'ok': True, 'libraryDir': folder, 'library': lib})
                    except Exception as error:
                        self._send({'error': str(error)}, 400)
                    return
                if path == '/library/pick-dir':
                    try:
                        def _pick_dir_on_main():
                            app = adsk.core.Application.get()
                            ui = app.userInterface
                            dlg = ui.createFolderDialog()
                            dlg.title = 'Choose Fusion Library Folder'
                            current = _library_dir()
                            if os.path.isdir(current):
                                dlg.initialDirectory = current
                            if dlg.showDialog() != adsk.core.DialogResults.DialogOK:
                                return None
                            return dlg.folder

                        chosen = bridge.call(_pick_dir_on_main, timeout=180)
                        if not chosen:
                            self._send({'ok': True, 'cancelled': True, 'libraryDir': _library_dir()})
                            return
                        resolved = os.path.abspath(os.path.expanduser(chosen))
                        os.makedirs(resolved, exist_ok=True)
                        cfg = _load_bridge_config()
                        cfg['libraryDir'] = resolved
                        _save_bridge_config(cfg)
                        lib = _load_library_index()
                        self._send({'ok': True, 'cancelled': False, 'libraryDir': resolved, 'library': lib})
                    except Exception as error:
                        self._send({'error': str(error)}, 500)
                    return
                self._send({'error': 'Unknown path %s.' % path}, 404)

        class _BridgeHTTPServer(ThreadingHTTPServer):
            daemon_threads = True
            allow_reuse_address = True

            def get_request(self_srv):
                conn, addr = super().get_request()
                with bridge._clients_lock:
                    bridge._client_sockets.add(conn)
                return conn, addr

            def shutdown_request(self_srv, request):
                with bridge._clients_lock:
                    bridge._client_sockets.discard(request)
                super().shutdown_request(request)

            def close_request(self_srv, request):
                with bridge._clients_lock:
                    bridge._client_sockets.discard(request)
                super().close_request(request)

        try:
            server = _BridgeHTTPServer(('127.0.0.1', port), Handler)
        except OSError as error:
            app = adsk.core.Application.get()
            app.log('Kerno Bridge could not open port %d: %s' % (port, error))
            _log_line('server failed on port %d: %s' % (port, error))
            return
        setattr(self, server_attr, server)
        _log_line('server listening on 127.0.0.1:%d' % port)
        try:
            server.serve_forever(poll_interval=0.2)
        except Exception:
            _log_line('server stopped (%d):\n%s' % (port, traceback.format_exc()))


def _restore_on_main():
    """Put the timeline back at the end. A read must never leave the design rolled back."""
    app = adsk.core.Application.get()
    document = app.activeDocument
    if document is None:
        raise RuntimeError('No document is open in Fusion.')
    design = adsk.fusion.Design.cast(document.products.itemByProductType('DesignProductType'))
    if design is None:
        raise RuntimeError('The open document is not a design.')
    timeline = design.timeline
    timeline.markerPosition = timeline.count
    _log_line('timeline restored to the end of %s' % (document.name or ''))
    return {'marker': timeline.markerPosition, 'count': timeline.count}


def _probe_on_main(name, item=None, which=0, attr=None, roll=False):
    """What a feature actually exposes. Guessing Fusion's API names has cost more time
    than asking it directly."""
    app = adsk.core.Application.get()
    document = app.activeDocument
    if document is None:
        raise RuntimeError('No document is open in Fusion.')
    design = adsk.fusion.Design.cast(document.products.itemByProductType('DesignProductType'))
    if design is None:
        raise RuntimeError('The open document is not a design.')
    root = design.rootComponent

    wanted = (name or '').strip().lower()
    target = None
    kind = ''
    try:
        features = root.features
        for index in range(features.count):
            feature = features.item(index)
            if (feature.name or '').strip().lower() == wanted:
                target = feature
                kind = 'feature'
                break
    except Exception:
        pass
    if target is None:
        try:
            sketches = root.sketches
            for index in range(sketches.count):
                sketch = sketches.item(index)
                if (sketch.name or '').strip().lower() == wanted:
                    target = sketch
                    kind = 'sketch'
                    break
        except Exception:
            pass
    if target is None:
        raise RuntimeError('No feature or sketch is called "%s". That name may be in another component.' % name)

    original_marker = None
    if roll:
        try:
            original_marker = design.timeline.markerPosition
        except Exception:
            original_marker = None
        _roll_to(design, target)

    if attr:
        try:
            target = getattr(target, attr)
            kind = '%s' % attr
        except Exception as error:
            raise RuntimeError('could not read %s: %s' % (attr, error))

    if item:
        try:
            collection = getattr(target, item)
            target = collection.item(int(which))
            kind = '%s.item(%d)' % (item, int(which))
        except Exception as error:
            raise RuntimeError('could not take item %s of %s: %s' % (which, item, error))

    attrs = sorted(attribute for attribute in dir(target) if not attribute.startswith('_'))

    interesting = {}
    for attribute in (
        'edgeSets',
        'edges',
        'faces',
        'bodies',
        'occurrences',
        'transform',
        'radius',
        'distance',
        'distanceOne',
        'distanceTwo',
        'isSymmetric',
        'profile',
        'modelParameters',
        'objectType',
        'contiguousEdges',
        'operation',
        'isKeepToolBodies',
        'targetBody',
        'toolBodies',
        'mirrorPlane',
        'patternComputeOption',
        'splitBodies',
        'splittingTool',
        'isSplittingToolExtended',
        'deletedFaces',
        'distanceValue',
        'angle',
        'value',
    ):
        if attribute not in attrs:
            continue
        try:
            value = getattr(target, attribute)
        except Exception as error:
            interesting[attribute] = 'error: %s' % error
            continue
        described = str(getattr(value, 'objectType', type(value).__name__))
        try:
            described += ' count=%d' % value.count
        except Exception:
            pass
        try:
            if isinstance(value, (int, float, str, bool)):
                described = '%s = %r' % (type(value).__name__, value)
        except Exception:
            pass
        interesting[attribute] = described

    try:
        model_parameters = []
        params = target.modelParameters
        for index in range(params.count):
            param = params.item(index)
            model_parameters.append({'name': param.name, 'expression': param.expression, 'unit': param.unit})
        interesting['modelParameters'] = model_parameters
    except Exception:
        pass

    if original_marker is not None:
        try:
            design.timeline.markerPosition = original_marker
        except Exception:
            pass

    return {
        'name': getattr(target, 'name', name),
        'kind': kind,
        'objectType': str(getattr(target, 'objectType', '?')),
        'attributes': attrs,
        'values': interesting,
    }


def _designs_on_main(include_hub):
    """Open documents answer at once. The hub is opt-in, cached, and time-boxed."""
    designs = list_open_documents()
    if not include_hub:
        return {'designs': designs, 'hub': False, 'truncated': False, 'cached': False}

    now = time.monotonic()
    if now - _hub_cache['at'] < HUB_CACHE_SECONDS:
        merged = _merge_designs(designs, _hub_cache['designs'])
        return {'designs': merged, 'hub': True, 'truncated': _hub_cache['truncated'], 'cached': True}

    cloud, truncated = list_cloud_designs()
    _hub_cache['at'] = time.monotonic()
    _hub_cache['designs'] = cloud
    _hub_cache['truncated'] = truncated
    return {
        'designs': _merge_designs(designs, cloud),
        'hub': True,
        'truncated': truncated,
        'cached': False,
    }


def _merge_designs(open_designs, cloud):
    """Open documents first. A saved open document is not listed a second time from the hub."""
    seen = {entry['id'] for entry in open_designs}
    merged = list(open_designs)
    for entry in cloud:
        key = 'file:%s' % entry['id']
        if key in seen:
            continue
        merged.append(entry)
    return merged


_hub_cache = {'at': 0.0, 'designs': [], 'truncated': False}


_bridge = None


def _start_watchdog():
    """Reload this add-in when its own file changes, so Stop/Run is not needed after an edit."""
    import sys

    if getattr(sys, '_kerno_bridge_watch', False):
        return
    sys._kerno_bridge_watch = True
    threading.Thread(target=_watch_source, name='kerno-bridge-watch', daemon=True).start()


def _watch_source():
    import importlib.util
    import sys

    path = os.path.abspath(__file__)
    try:
        last = os.path.getmtime(path)
    except Exception:
        return
    while True:
        time.sleep(2.0)
        try:
            now = os.path.getmtime(path)
        except Exception:
            continue
        if now == last:
            continue
        module = sys.modules.get(__name__)
        old = getattr(module, '_bridge', None) if module is not None else None
        if old is not None and any(j.get('state') in ('queued', 'running') for j in getattr(old, 'library_jobs', {}).values()):
            continue
        last = now
        _log_line('source changed; reloading the add-in')
        # Load the new file first. A build that will not import must never take the
        # running bridge down with it: the old one stays up until the new one is ready.
        try:
            spec = importlib.util.spec_from_file_location('kerno_bridge_reloaded', path)
            if spec is None or spec.loader is None:
                raise RuntimeError('no loader for %s' % path)
            fresh = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(fresh)
        except Exception:
            _log_line('that build did not load; the running bridge is untouched:\n' + traceback.format_exc())
            continue

        try:
            old = getattr(module, '_bridge', None) if module is not None else None
            if old is not None:
                old.stop()
        except Exception:
            _log_line('the old bridge did not stop cleanly:\n' + traceback.format_exc())

        try:
            fresh.run(None)
            if module is not None:
                # Fusion calls run/stop on the module it holds; hand it the new ones.
                module.run = fresh.run
                module.stop = fresh.stop
                module._bridge = getattr(fresh, '_bridge', None)
                module._reloaded = fresh
            _log_line('reloaded from disk')
        except Exception:
            _log_line('the new build did not start:\n' + traceback.format_exc())
            try:
                if module is not None:
                    module._bridge = None
                    module.run(None)
                    _log_line('back on the previous build')
            except Exception:
                _log_line('could not restart the previous build:\n' + traceback.format_exc())


def run(_context):
    global _bridge
    try:
        if _bridge is not None:
            _log_line('run() called while already running; ignored')
            return
        _log_line('run() starting')
        _bridge = Bridge()
        _bridge.start()
        _start_watchdog()
        _log_line('run() started on port %d' % _bridge.port)
    except Exception:
        _log_line('run() failed:\n' + traceback.format_exc())
        _bridge = None
        raise


def stop(_context):
    global _bridge
    _log_line('stop()')
    if _bridge is None:
        return
    try:
        _bridge.stop()
    finally:
        _bridge = None
