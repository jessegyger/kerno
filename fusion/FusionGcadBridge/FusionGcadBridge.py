# GCAD Bridge for Fusion 360
#
# Serves the designs you have in Fusion to gcad on 127.0.0.1, and walks a design's
# timeline into a manifest that gcad can replay step by step.
#
# Install: copy this folder to
#   %APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns\FusionGcadBridge
# then restart Fusion, and start it from Scripts and Add-Ins -> Add-Ins -> GCAD Bridge -> Run.
#
# The first run writes token.txt next to this file. Paste that token into the gcad
# Fusion Import window (it is remembered). Any other page in your browser would need
# the same token to reach Fusion.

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

BRIDGE_NAME = 'GCAD Bridge'
BRIDGE_BUILD = '2026-12-02.4 custom-library-dir'
PUMP_EVENT = 'GcadBridgePump'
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
    'thumb.png': 'image/png',
    'preview.gmesh': 'application/octet-stream',
}

_handlers = []


def _here():
    return os.path.dirname(os.path.abspath(__file__))


def _log_line(message):
    """A file beside the add-in. Fusion's Text Commands is easy to miss, and this survives."""
    try:
        with open(os.path.join(_here(), 'gcad-bridge.log'), 'a', encoding='utf-8') as handle:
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
    ok, start_param, end_param = evaluator.getParameterExtents()
    if not ok:
        raise RuntimeError('the arc has no parameter range')
    ok, start_point, _ = evaluator.getPointAtParameter(start_param)
    if not ok:
        raise RuntimeError('the arc start would not evaluate')
    ok, mid_point, _ = evaluator.getPointAtParameter(start_param + (end_param - start_param) * 0.5)
    if not ok:
        raise RuntimeError('the arc middle would not evaluate')
    ok, end_point, _ = evaluator.getPointAtParameter(end_param)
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
        # Half a circle: step off the chord to one side.
        mx, my = -sy, sx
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
    """One sketch curve in sketch-space mm, or None for a curve gcad cannot take yet."""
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


def serialize_sketch(sketch):
    """Every curve in the sketch, plus what could not be read.

    A dropped curve used to vanish without a word, which is how a rounded rectangle
    arrived with gaps at the corners. The caller turns a non-empty `dropped` into a
    reason so the step is reported instead of half-built.
    """
    curves = []
    found = {'lines': 0, 'arcs': 0, 'circles': 0}
    dropped = []
    try:
        collection = sketch.sketchCurves
    except Exception:
        return curves, found, ['the curve collection']

    for attribute, key, singular in (
        ('sketchLines', 'lines', 'line'),
        ('sketchArcs', 'arcs', 'arc'),
        ('sketchCircles', 'circles', 'circle'),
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
    return curves, found, dropped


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
        or ('%s has no gcad equivalent yet. The importer rebuilds sketches, extrudes, fillets, chamfers, moves, body copies, and body removes.'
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


def serialize_extrude(feature, index, curves_for_sketch):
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
    base = {
        'kind': 'feature',
        'type': 'extrude',
        'id': feature_id(feature, index),
        'name': feature.name or 'Extrude',
    }
    if not profile_objects:
        return unsupported(
            feature,
            index,
            'Extrude %s: gcad could not read the profiles it was built from. [%s]'
            % (feature.name or '', _profile_report(feature.profile, curves_for_sketch)),
        )
    if not sketch_name or sketch_name not in curves_for_sketch:
        return unsupported(
            feature,
            index,
            'Extrude %s: none of its profile curves belong to a sketch this export read (%d sketch(es) on the timeline). It is probably built in another component, which is not read yet. [%s]'
            % (feature.name or '', len(curves_for_sketch), _profile_report(feature.profile, curves_for_sketch)),
        )
    curves = curves_for_sketch[sketch_name]
    profiles = []
    for item in profile_objects:
        indexes = profile_curves(item, curves)
        if indexes is None:
            return unsupported(
                feature,
                index,
                'Extrude %s: gcad could not match one of its profiles to the sketch curves it came from. [%s]'
                % (feature.name or '', _profile_report(item, curves_for_sketch)),
            )
        entry = {'curves': indexes}
        # The area tells gcad which region Fusion meant even when the sketch has two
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
            return unsupported(feature, index, 'Extrude %s is a "through all". gcad extrudes a distance, so give it one.' % (feature.name or ''))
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
    if distance is None:
        return unsupported(feature, index, 'Extrude %s has a distance gcad could not read.' % (feature.name or ''))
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
            return unsupported(feature, index, 'Extrude %s is an Intersect. gcad extrudes join, cut, or new only.' % (feature.name or ''))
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
    if span == 'symmetric':
        base['note'] = 'Fusion symmetric extrudes are measured across the whole width.'
    # A join or cut lands in a particular body. gcad would otherwise pick whichever body
    # it made last, which is how a join ended up cutting into nothing.
    if operation in ('join', 'cut'):
        participants = _bodies_of(feature)
        if participants:
            base['targets'] = participants
    return base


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


def edge_sets_of(feature):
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
        entry = {'edges': [], 'size': None, 'size2': None}
        for attribute in ('radius', 'distance', 'distanceOne'):
            value = _expression_of_parameter(getattr(edge_set, attribute, None))
            if value:
                entry['size'] = value
                break
        value2 = _expression_of_parameter(getattr(edge_set, 'distanceTwo', None))
        if value2:
            entry['size2'] = value2
        try:
            edges = edge_set.edges
            count_edges = edges.count
        except Exception as error:
            _log_line('edge set %d of %s would not give its edges: %s' % (set_index, getattr(feature, 'name', '?'), error))
            count_edges = 0
        for edge_index in range(count_edges):
            try:
                edge = edges.item(edge_index)
                evaluator = edge.geometry.evaluator
                ok, start_param, end_param = evaluator.getParameterExtents()
                point = evaluator.getPointAtParameter(start_param + (end_param - start_param) * 0.5)[1]
            except Exception:
                try:
                    point = edge.geometry.evaluate(0.5)[0]
                except Exception:
                    continue
            entry['edges'].append({'midpoint': point_mm(point)})
        sets.append(entry)
    return sets


def serialize_edges_feature(feature, index, kind):
    sets = edge_sets_of(feature)
    targets = []
    sizes = []
    for entry in sets:
        targets.extend(entry['edges'])
        sizes.append(entry)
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
        return unsupported(feature, index, '%s %s has a size gcad could not read.' % (kind.capitalize(), feature.name or ''))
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
    return base


def _describe_body(body):
    """Where a body is, in the terms that find it again in gcad."""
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
    """The bodies a feature grabbed, with the box that finds them again in gcad."""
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
            '%s %s: gcad could not read the bodies it uses.'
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

    gcad can find a face from its centroid alone, so the face's name does not matter.
    OffsetFacesFeature keeps the faces it offsets in inputFaces, not in faces, the same
    way CopyPasteBody keeps its source separately.
    """
    found = []
    for attribute in ('inputFaces', 'faces', 'deletedFaces'):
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
            '%s %s: gcad could not read the faces it uses.'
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
        return unsupported(feature, index, 'Offset faces %s has a distance gcad could not read.' % (feature.name or ''))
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
            'Combine %s: gcad could not read its target and tool bodies.' % (feature.name or ''),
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
            for body in _unwrap_bodies(feature.bodies):
                described = _describe_body(body)
                if described:
                    targets.append(described)
        except Exception:
            targets = []
    tool = None
    try:
        splitting = feature.splittingTool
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
        if entry.get('at') and entry.get('normal'):
            tool = {'kind': 'face', **entry}
            if described:
                tool['body'] = described
    except Exception:
        tool = None
    if not targets or tool is None:
        return unsupported(feature, index, 'Split %s: gcad could not read the bodies and the tool it uses.' % (feature.name or ''))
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
    """Mirror bodies across a planar face."""
    targets = []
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
        try:
            entry['at'] = point_mm(mirror_plane.centroid)
        except Exception:
            pass
        try:
            entry['normal'] = vec_mm(mirror_plane.geometry.normal, 1.0)
        except Exception:
            pass
        if entry.get('at') and entry.get('normal'):
            plane = {'kind': 'face', **entry}
            described = _describe_body(getattr(mirror_plane, 'body', None))
            if described:
                plane['body'] = described
    except Exception:
        plane = None
    if not targets or plane is None:
        return unsupported(feature, index, 'Mirror %s: gcad could not read the bodies and the plane it uses.' % (feature.name or ''))
    return {
        'kind': 'feature',
        'type': 'mirror',
        'id': feature_id(feature, index),
        'name': feature.name or 'Mirror',
        'targets': targets,
        'plane': plane,
    }


def serialize_move(feature, index):
    """Move bodies by Fusion's own matrix, as gcad's translate plus XYZ rotation."""
    import math

    targets = _bodies_of(feature)

    if not targets:
        return unsupported(feature, index, 'Move %s: gcad could not read the bodies it moves.' % (feature.name or ''))

    values = []
    try:
        values = list(feature.transform.asArray())
    except Exception:
        values = []
    if len(values) < 12:
        return unsupported(feature, index, 'Move %s has a transform gcad could not read.' % (feature.name or ''))

    tx, ty, tz = mm(values[3]), mm(values[7]), mm(values[11])
    r00, r01, r02 = values[0], values[1], values[2]
    r10, r11, r12 = values[4], values[5], values[6]
    r20, r21, r22 = values[8], values[9], values[10]

    # gcad rotates about X, then Y, then Z, so this is R = Rz * Ry * Rx.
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
        'type': 'move',
        'id': feature_id(feature, index),
        'name': feature.name or 'Move',
        'targets': targets,
        'translation': [tx, ty, tz],
        'rotation': [math.degrees(rx), math.degrees(ry), math.degrees(rz)],
    }
    straight = all(abs(value) < 1e-9 for value in step['rotation'])
    if not straight:
        step['note'] = 'Rotation taken from the Fusion transform about the world origin.'
    return step


def build_manifest(document):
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
    except Exception:
        original_marker = None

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
        elif not curves:
            reason = 'Sketch %s has no lines, arcs, or circles.' % sketch.name
        if reason:
            warnings.append(reason)
        sketch_info[sketch.name] = {
            'curves': curves,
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

    for order, rank, item in entries:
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
        else:
            steps.append(unsupported(feature, order))

    expected = len(entries)
    if len(steps) < expected:
        warnings.append('%d timeline step(s) were left out.' % (expected - len(steps)))

    # Put his timeline back where he left it.
    try:
        if original_marker is not None:
            design.timeline.markerPosition = original_marker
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
    """Put the timeline just before this feature so its own inputs can be read."""
    try:
        index = feature.timelineObject.index
    except Exception:
        return
    try:
        timeline = design.timeline
        if timeline.markerPosition != index:
            timeline.markerPosition = index
    except Exception:
        pass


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


# --- local Fusion library (%LOCALAPPDATA%/gcad-fusion-library or custom folder) ---
def _bridge_config_path():
    return os.path.join(_here(), 'config.json')


def _load_bridge_config():
    try:
        with open(_bridge_config_path(), 'r', encoding='utf-8') as handle:
            data = json.load(handle)
        if isinstance(data, dict):
            return data
    except Exception:
        pass
    return {}


def _save_bridge_config(data):
    path = _bridge_config_path()
    tmp = '%s.tmp.%s' % (path, uuid.uuid4().hex[:8])
    with open(tmp, 'w', encoding='utf-8') as handle:
        json.dump(data, handle, indent=2)
    os.replace(tmp, path)


def _library_dir():
    override = os.environ.get('KERNO_FUSION_LIBRARY_DIR') or os.environ.get('GCAD_FUSION_LIBRARY_DIR')
    if override:
        return os.path.abspath(override)
    cfg_dir = (_load_bridge_config().get('libraryDir') or '').strip()
    if cfg_dir:
        return os.path.abspath(os.path.expanduser(cfg_dir))
    home = os.path.expanduser('~')
    preferred = os.path.join(home, 'kerno-fusion-library')
    if os.path.isdir(preferred):
        return preferred
    # Keep existing legacy gcad-fusion-library folder so users don't lose prior exports.
    legacy_base = os.environ.get('LOCALAPPDATA') or home
    legacy = os.path.join(legacy_base, 'gcad-fusion-library')
    if os.path.isdir(legacy):
        return legacy
    return preferred


def _library_index_path():
    return os.path.join(_library_dir(), 'library.json')


def _library_designs_dir():
    return os.path.join(_library_dir(), 'designs')


def library_key(design_id):
    raw = (design_id or 'design').strip()
    clean = re.sub(r'[^A-Za-z0-9._-]+', '_', raw).strip('._-')[:48] or 'design'
    digest = hashlib.sha1(raw.encode('utf-8')).hexdigest()[:10]
    return '%s__%s' % (clean, digest)


def normalize_design_id(design_id):
    raw = (design_id or '').strip()
    if raw.startswith('open:') or raw.startswith('file:'):
        return raw
    return 'file:%s' % raw if raw else ''


def _atomic_write_bytes(path, raw_bytes):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = '%s.tmp.%s' % (path, uuid.uuid4().hex[:8])
    with open(tmp, 'wb') as handle:
        handle.write(raw_bytes)
    os.replace(tmp, path)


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
    thumb_count = 0
    for entry in designs.values():
        entry_total = int(entry.get('totalBytes') or 0)
        total_bytes += entry_total
        files = entry.get('files') or {}
        if files.get('model.step'):
            step_count += 1
        if files.get('manifest.json'):
            manifest_count += 1
        if files.get('thumb.png'):
            thumb_count += 1
        if any(k != 'meta.json' for k in files.keys()):
            exported_count += 1
    lib['totalBytes'] = total_bytes
    lib['designCount'] = len(designs)
    lib['exportedCount'] = exported_count
    lib['stepCount'] = step_count
    lib['manifestCount'] = manifest_count
    lib['thumbCount'] = thumb_count
    lib['libraryDir'] = _library_dir()
    lib['version'] = 1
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
    needs_update = bool(
        has_step and (
            (exported_ver and cur_ver and str(exported_ver) != str(cur_ver))
            or (exported_upd and cur_upd and str(exported_upd) > str(cur_upd))
        )
    )

    return {
        'key': key,
        'designId': meta.get('designId', ''),
        'name': meta.get('name', 'Untitled'),
        'project': meta.get('project', ''),
        'folder': meta.get('folder', ''),
        'folderPath': meta.get('folderPath', ''),
        'version': cur_ver,
        'exportedVersion': exported_ver,
        'updated': cur_upd,
        'exportedUpdated': exported_upd,
        'created': meta.get('created', ''),
        'isOpen': bool(meta.get('isOpen', False)),
        'exportedAt': meta.get('exportedAt'),
        'manifestAt': meta.get('manifestAt'),
        'allBodiesExported': bool(meta.get('allBodiesExported', False)),
        'needsUpdate': needs_update,
        'bodyCount': meta.get('bodyCount', 0),
        'solidBodyCount': meta.get('solidBodyCount', 0),
        'sketchCount': meta.get('sketchCount', 0),
        'featureCount': meta.get('featureCount', 0),
        'timelineCount': meta.get('timelineCount', 0),
        'componentCount': meta.get('componentCount', 0),
        'occurrenceCount': meta.get('occurrenceCount', 0),
        'parameterCount': len(meta.get('parameters') or []),
        'files': files,
        'stepBytes': (files.get('model.step') or {}).get('size', 0),
        'metaBytes': (files.get('meta.json') or {}).get('size', 0) + (files.get('manifest.json') or {}).get('size', 0),
        'totalBytes': total,
        'hasStep': 'model.step' in files,
        'hasManifest': 'manifest.json' in files,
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
        queue.append((rf, 0, display_proj, rf_name))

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
                queue.append((active_folder, 0, af_proj, af_name))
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
        folder, depth, proj_name, folder_path = queue.pop(0)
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

                items.append(
                    {
                        'designId': 'file:%s' % file_id,
                        'rawId': file_id,
                        'name': name,
                        'project': actual_proj,
                        'folder': folder_name,
                        'folderPath': folder_path,
                        'version': ver,
                        'updated': updated,
                        'created': created,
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
                    queue.append((sub, depth + 1, proj_name, sub_path))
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


def _export_single_library_item_on_main(design_id, formats, walk_timeline, overwrite, seed_entry):
    app = adsk.core.Application.get()
    canonical_id = normalize_design_id(design_id)
    key = library_key(canonical_id)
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
        _log_line('library export %s: opening' % seed_name)
        document, opened_by_us = _open_document_with_flag(canonical_id)
        design = adsk.fusion.Design.cast(document.products.itemByProductType('DesignProductType'))
        if design is None:
            raise RuntimeError('%s is not a Fusion design.' % (document.name or 'That document'))

        root = design.rootComponent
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
                _export_design_format(design, root, fmt, out_path)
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

        # Checkpoint metadata right after formats finish BEFORE timeline walk, so if a huge
        # Mesh-to-BRep timeline rollback takes very long or crashes Fusion, STEP/STL are preserved.
        now_iso = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        step_size = os.path.getsize(step_path) if os.path.isfile(step_path) else 0
        if formats:
            exported_at = now_iso
            exported_version = info.get('version') or (seed_entry or {}).get('version') or existing_meta.get('version') or ''
            exported_updated = info.get('updated') or (seed_entry or {}).get('updated') or existing_meta.get('updated') or ''
            all_bodies_exported = True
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
        if walk_timeline:
            manifest_path = os.path.join(folder, 'manifest.json')
            if overwrite or not os.path.isfile(manifest_path):
                try:
                    manifest = build_manifest(document)
                    _atomic_write_json(manifest_path, manifest)
                    manifest_at = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
                    manifest_stats = {
                        'stepCount': len(manifest.get('steps') or []),
                        'warningCount': len(manifest.get('warnings') or []),
                    }
                    for w in (manifest.get('warnings') or []):
                        if w not in warnings:
                            warnings.append(w)
                except Exception as mf_err:
                    warnings.append('Timeline walk skipped: %s' % (str(mf_err) or mf_err.__class__.__name__))

        step_size = os.path.getsize(step_path) if os.path.isfile(step_path) else 0
        merged_meta = {
            **checkpoint_meta,
            'manifestAt': manifest_at,
            'manifestStats': manifest_stats,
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
        self.library_jobs = {}
        self.server = None
        self.thread = None
        self.alt_server = None
        self.alt_thread = None
        self.custom_event = None
        self._clients_lock = threading.Lock()
        self._client_sockets = set()
        self.port = int(os.environ.get('GCAD_BRIDGE_PORT', str(DEFAULT_PORT)))
        self.alt_port = 8766 if ('GCAD_BRIDGE_PORT' not in os.environ and self.port == 8765) else None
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
            name='gcad-bridge-http',
            daemon=True,
        )
        self.thread.start()
        if self.alt_port is not None:
            self.alt_thread = threading.Thread(
                target=lambda: self._serve_on(self.alt_port, 'alt_server'),
                name='gcad-bridge-http-lib',
                daemon=True,
            )
            self.alt_thread.start()
        app.log('GCAD Bridge %s serving on http://127.0.0.1:%d' % (BRIDGE_BUILD, self.port))
        app.log('In gcad: File -> Fusion Import -> Connect. No token needed from mycad.space.')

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
            app.log('GCAD Bridge exporting %s' % (document.name or ''))
            manifest = build_manifest(document)
            job['manifest'] = manifest
            job['total'] = len(manifest['steps'])
            job['step'] = len(manifest['steps'])
            job['state'] = 'done'
            job['message'] = 'Exported %d step(s).' % len(manifest['steps'])
            app.log('GCAD Bridge exported %d step(s) from %s' % (len(manifest['steps']), document.name or ''))
        except Exception as error:
            job['state'] = 'failed'
            job['message'] = str(error) or error.__class__.__name__
            app.log('GCAD Bridge export failed: %s' % job['message'])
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
            name='gcad-lib-scan-' + job_id,
            daemon=True,
        )
        thread.start()
        return job

    def _run_library_scan_job(self, job, include_open, max_depth):
        scan_id = job['id']
        try:
            job['state'] = 'running'
            discovered = {}
            if include_open:
                job['message'] = 'Scanning all Fusion hubs & projects…'
                open_docs = self.call(list_open_documents, timeout=30)
                for entry in open_docs:
                    cid = normalize_design_id(entry.get('id'))
                    key = library_key(cid)
                    discovered[key] = {
                        'key': key,
                        'designId': cid,
                        'name': entry.get('name') or 'Untitled',
                        'project': entry.get('project') or '',
                        'folder': entry.get('folder') or '',
                        'folderPath': entry.get('folder') or '',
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
                    key = library_key(cid)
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
            name='gcad-lib-export-' + job_id,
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
                key = library_key(cid)
                with self.library_lock:
                    lib = _load_library_index()
                    seed = dict((lib.get('designs') or {}).get(key) or {'key': key, 'designId': cid, 'name': cid})
                name = seed.get('name') or cid
                job['step'] = idx
                job['currentDesignId'] = cid
                job['currentName'] = name
                job['message'] = 'Exporting %d of %d: %s' % (idx + 1, max(1, total), name)
                try:
                    res = self.call(
                        lambda c=cid, fmts=list(formats), wt=walk_timeline, ow=overwrite, sd=seed: _export_single_library_item_on_main(
                            c, fmts, wt, ow, sd
                        ),
                        timeout=None,
                    )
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
        if not key or not re.match(r'^[A-Za-z0-9._-]+$', key):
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
        if not key or not re.match(r'^[A-Za-z0-9._-]+$', key):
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

    def delete_library_designs(self, keys):
        removed = []
        with self.library_lock:
            lib = _load_library_index()
            for key in (keys or []):
                if not key or not re.match(r'^[A-Za-z0-9._-]+$', str(key)):
                    continue
                folder = os.path.join(_library_designs_dir(), str(key))
                if os.path.isdir(folder):
                    shutil.rmtree(folder, ignore_errors=True)
                if str(key) in lib['designs']:
                    lib['designs'].pop(str(key), None)
                    removed.append(str(key))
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
                self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-GCAD-Bridge, X-GCAD-Token')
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
                return (self.headers.get('X-GCAD-Token') or '') == bridge.token

            def do_OPTIONS(self):
                self._begin(204)
                self.end_headers()

            def do_GET(self):
                if bridge.stopping:
                    self._send({'error': 'GCAD Bridge is reloading — retry in a moment.'}, 503)
                    return
                path = self.path.split('?')[0]
                if path == '/health':
                    self._send({'ok': True, 'product': BRIDGE_NAME, 'version': '1.0', 'port': bridge.port, 'build': BRIDGE_BUILD})
                    return
                if not self._authorised():
                    self._send({'error': 'This page may not use the bridge. gcad at mycad.space needs no token; any other page needs the token from token.txt.'}, 401)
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
                    if not key or not re.match(r'^[A-Za-z0-9._-]+$', key) or not mime:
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
                self._send({'error': 'Unknown path %s.' % path}, 404)

            def do_POST(self):
                if bridge.stopping:
                    self._send({'error': 'GCAD Bridge is reloading — retry in a moment.'}, 503)
                    return
                path = self.path.split('?')[0]
                if not self._authorised():
                    self._send({'error': 'The gcad token does not match.'}, 401)
                    return
                length = int(self.headers.get('Content-Length') or 0)
                payload = {}
                if length:
                    try:
                        payload = json.loads(self.rfile.read(length).decode('utf-8'))
                    except Exception:
                        payload = {}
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
                        self._send(bridge.delete_library_designs(payload.get('keys') or []))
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
            app.log('GCAD Bridge could not open port %d: %s' % (port, error))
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

    if getattr(sys, '_gcad_bridge_watch', False):
        return
    sys._gcad_bridge_watch = True
    threading.Thread(target=_watch_source, name='gcad-bridge-watch', daemon=True).start()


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
            spec = importlib.util.spec_from_file_location('gcad_bridge_reloaded', path)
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
