"""Prove the bridge works without Fusion.

Runs the real add-in module against a fake `adsk` API, starts the real HTTP server,
and exercises /health, /designs, /export and /job the way Kerno does.

    python selftest.py

Exit code 0 means the server, the JSON shapes, and the timeline walk all work.
It cannot prove the Fusion API calls are named correctly, but it catches every
mistake in the code around them.
"""

import importlib.util
import json
import os
import sys
import threading
import time
import types
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 8799


# --- a tiny stand-in for the Fusion API --------------------------------------
class _Point:
    def __init__(self, x, y, z=0.0):
        self.x, self.y, self.z = x, y, z


class _Object:
    def __init__(self, x, y, z):
        self.x, self.y, self.z = x, y, z


class _Transform:
    def asArray(self):
        # rows: X axis, Y axis, Z axis, origin
        return [1.0, 0.0, 0.0, 0.0,
                0.0, 1.0, 0.0, 0.0,
                0.0, 0.0, 1.0, 0.0,
                0.0, 0.0, 0.0, 1.0]


class _Line:
    isConstruction = False

    def __init__(self, x0, y0, x1, y1):
        self.startSketchPoint = types.SimpleNamespace(geometry=_Point(x0, y0))
        self.endSketchPoint = types.SimpleNamespace(geometry=_Point(x1, y1))


class _Collection:
    def __init__(self, items):
        self._items = items
        self.count = len(items)

    def item(self, index):
        return self._items[index]


class _Empty:
    count = 0

    def item(self, index):
        raise IndexError(index)


class _ArcEvaluator:
    """Fusion curves expose an evaluator, not evaluate(). The fake matches that."""

    def getParameterExtents(self):
        return (True, 0.0, 1.0)

    def getPointAtParameter(self, parameter):
        import math
        angle = parameter * math.pi / 2.0
        return (True, _Point(20.0 * math.cos(angle), 20.0 * math.sin(angle)), None)


class _Arc:
    isConstruction = False
    objectType = 'adsk::fusion::SketchArc'

    def __init__(self):
        self.centerSketchPoint = types.SimpleNamespace(geometry=_Point(0.0, 0.0))
        self.startSketchPoint = types.SimpleNamespace(geometry=_Point(20.0, 0.0))
        self.endSketchPoint = types.SimpleNamespace(geometry=_Point(0.0, 20.0))
        self.radius = 20.0
        self.geometry = types.SimpleNamespace(evaluator=_ArcEvaluator())


class _FailingArcEvaluator:
    """An evaluator that cannot answer, so the export must fall back to centre/radius."""

    def getParameterExtents(self):
        raise RuntimeError('no parameter range')


class _HalfCircleArc:
    """Half a circle of 12.75 mm radius about the origin, like EV Mic Clip's clip-back.

    The fallback used to apply the radius twice on this case: mid came out at
    -R * R / 10 (-16.25625 mm) instead of -R (-12.75 mm), which widened every body
    built on the arc by 3.5 mm and made the cut on it miss its target.
    """

    isConstruction = False
    objectType = 'adsk::fusion::SketchArc'

    def __init__(self):
        self.centerSketchPoint = types.SimpleNamespace(geometry=_Point(0.0, 0.0))
        self.startSketchPoint = types.SimpleNamespace(geometry=_Point(0.0, 1.275))
        self.endSketchPoint = types.SimpleNamespace(geometry=_Point(0.0, -1.275))
        self.radius = 1.275
        self.geometry = types.SimpleNamespace(evaluator=_FailingArcEvaluator())



class _SketchCurves:
    def __init__(self, lines, arcs=None, circles=None):
        self.sketchLines = _Collection(lines)
        self.sketchArcs = _Collection(arcs or [])
        self.sketchCircles = _Collection(circles or [])


class _Sketch:
    name = 'Sketch1'

    def __init__(self, lines, arcs=None):
        self.transform = _Transform()
        self.sketchCurves = _SketchCurves(lines, arcs)
        self.timelineObject = types.SimpleNamespace(index=0)
        # A sketch entity knows its sketch; some extrudes do not know it from the profile.
        for entity in list(lines) + list(arcs or []):
            entity.parentSketch = self


class _SketchFeature:
    objectType = 'adsk::fusion::SketchFeature'
    isSuppressed = False
    name = 'Sketch1'

    def __init__(self, sketch):
        self.sketch = sketch
        self.timelineObject = types.SimpleNamespace(index=0)


class _ProfileCurve:
    def __init__(self, entity):
        self.sketchEntity = entity


class _ProfileLoop:
    def __init__(self, entity):
        self.profileCurves = _Collection([_ProfileCurve(entity)])


class _Profile:
    """Mirrors adsk.fusion.Profile: loops of profile curves over sketch entities."""

    def __init__(self, sketch, entity):
        self.parentSketch = sketch
        self.profileLoops = _Collection([_ProfileLoop(entity)])


class _ExtentDefinition:
    def __init__(self, expression):
        self.distance = types.SimpleNamespace(expression=expression)


class _ExtrudeFeature:
    objectType = 'adsk::fusion::ExtrudeFeature'
    isSuppressed = False
    name = 'Extrude1'
    operation = 4  # NewBodyFeatureOperation
    extentDirection = 1  # PositiveExtentDirection
    extentType = 1  # OneSideFeatureExtentType

    def __init__(self, sketch, entity, expression):
        self.profile = _Profile(sketch, entity)
        self.extentOne = _ExtentDefinition(expression)
        self.timelineObject = types.SimpleNamespace(index=1)
        self.modelParameters = _Empty()

    @property
    def edgeSets(self):
        return _Empty()


class _BlindProfile(_Profile):
    """A profile that will not name its sketch. Some real extrudes behave this way."""

    def __init__(self, sketch, entity):
        self.profileLoops = _Collection([_ProfileLoop(entity)])

    @property
    def parentSketch(self):
        raise AttributeError('parentSketch is empty on this profile')


class _BlindExtrudeFeature(_ExtrudeFeature):
    name = 'Extrude2'

    def __init__(self, sketch, entity, expression):
        super().__init__(sketch, entity, expression)
        self.profile = _BlindProfile(sketch, entity)
        self.timelineObject = types.SimpleNamespace(index=2)


class _MultiExtrudeFeature(_ExtrudeFeature):
    """Several regions extruded together: Fusion hands back an ObjectCollection."""

    name = 'Extrude3'

    def __init__(self, sketch, entity, expression):
        super().__init__(sketch, entity, expression)
        self.profile = _Collection([_Profile(sketch, entity), _Profile(sketch, entity)])
        self.timelineObject = types.SimpleNamespace(index=3)


class _BRepBody:
    name = 'Main Body'
    isVisible = True
    isLightBulbOn = True
    isSolid = True
    volume = 12.5
    area = 34.0
    faces = _Collection([object()] * 6)
    edges = _Collection([object()] * 12)
    boundingBox = types.SimpleNamespace(minPoint=_Point(0.0, 0.0, 0.0), maxPoint=_Point(4.0, 2.0, 1.0))


class _HiddenBRepBody:
    name = 'Hidden Pocket'
    isVisible = False
    isLightBulbOn = False
    isSolid = True
    volume = 4.0
    area = 12.0
    faces = _Collection([object()] * 4)
    edges = _Collection([object()] * 8)
    boundingBox = types.SimpleNamespace(minPoint=_Point(0.0, 0.0, 0.0), maxPoint=_Point(2.0, 1.0, 1.0))


class _ExportManager:
    def createSTEPExportOptions(self, filename):
        return ('step', filename)

    def createFusionArchiveExportOptions(self, filename):
        return ('f3d', filename)

    def createSTLExportOptions(self, _root, filename):
        return types.SimpleNamespace(filename=filename, kind='stl')

    def createIGESExportOptions(self, filename):
        return ('iges', filename)

    def createSATExportOptions(self, filename):
        return ('sat', filename)

    def createSMTExportOptions(self, filename):
        return ('smt', filename)

    def execute(self, opts):
        path = opts.filename if hasattr(opts, 'filename') else opts[1]
        kind = opts.kind if hasattr(opts, 'kind') else opts[0]
        with open(path, 'wb') as handle:
            handle.write(('FAKE-%s-DATA' % kind.upper()).encode('utf-8'))
        return True


class _Root:
    name = 'Root'
    isBodiesFolderLightBulbOn = True

    def __init__(self, features, sketches=None):
        self.features = _Collection(features)
        self.sketches = _Collection(sketches or [])
        self.hiddenBody = _HiddenBRepBody()
        self.bRepBodies = _Collection([_BRepBody(), self.hiddenBody])
        self.allOccurrences = _Empty()


class _UserParameters:
    count = 0

    def item(self, index):
        raise IndexError(index)


class _Design:
    def __init__(self):
        self.line = _Line(0, 0, 40, 0)
        # A rounded rectangle arrives as trimmed lines plus an arc. The arc is what
        # used to be dropped, leaving the corners open.
        self.sketch = _Sketch([self.line], [_Arc()])
        # The real API keeps sketches out of Component.features. This fixture does too,
        # which is the bug the self-test exists to catch.
        self.rootComponent = _Root(
            [
                _ExtrudeFeature(self.sketch, self.line, '10 mm'),
                _BlindExtrudeFeature(self.sketch, self.line, '4 mm'),
                _MultiExtrudeFeature(self.sketch, self.line, '2 mm'),
            ],
            [self.sketch],
        )
        self.userParameters = _UserParameters()
        self.allComponents = _Collection([self.rootComponent])
        self.allOccurrences = _Empty()
        self.exportManager = _ExportManager()
        self.timeline = types.SimpleNamespace(count=4, markerPosition=4)


class _Products:
    def __init__(self, design):
        self._design = design

    def itemByProductType(self, product_type):
        return self._design if product_type == 'DesignProductType' else None


class _Document:
    name = 'Selftest Part'
    dataFile = None

    def __init__(self, design):
        self.products = _Products(design)


class _Event:
    def __init__(self, handler=None):
        self.handler = handler

    def add(self, handler):
        self.handler = handler

    def remove(self, handler):
        self.handler = None


class _CloudDataFile:
    id = 'urn:adsk.wipprod:dm.lineage:legacy10yr'
    name = 'Legacy 10yr Box'
    fileExtension = 'f3d'
    versionNumber = 3
    # No dateTimeLastModified attribute (matches real Fusion DataFile objects)
    dateModified = 1480000000


class _CloudSubFolder:
    id = 'folder:sub1'
    name = '2016 Projects'
    dataFiles = _Collection([_CloudDataFile()])
    dataFolders = _Empty()


class _CloudRootFolder:
    id = 'folder:root1'
    name = 'Personal Root'
    dataFiles = _Empty()
    dataFolders = _Collection([_CloudSubFolder()])


class _CloudProject:
    id = 'proj:legacy'
    name = 'Personal Archive'
    rootFolder = _CloudRootFolder()


class _CloudHub:
    name = 'Personal Hub'
    dataProjects = _Collection([_CloudProject()])


class _App:
    def __init__(self):
        self.design = _Design()
        self.documents = _Collection([_Document(self.design)])
        self.data = types.SimpleNamespace(dataProjects=_Empty(), dataHubs=_Collection([_CloudHub()]))
        self.activeViewport = None
        self.events = {}
        self.logged = []

    def registerCustomEvent(self, event_id):
        event = _Event()
        self.events[event_id] = event
        return event

    def unregisterCustomEvent(self, event_id):
        self.events.pop(event_id, None)

    def fireCustomEvent(self, event_id, data):
        event = self.events.get(event_id)
        if event and event.handler:
            event.handler.notify(data)

    def log(self, message):
        self.logged.append(str(message))


_APP = _App()


def _install_fake_adsk():
    core = types.ModuleType('adsk.core')

    class Application:
        @staticmethod
        def get():
            return _APP

    core.Application = Application
    core.Matrix3D = object

    class CustomEventHandler:
        def notify(self, args):
            raise NotImplementedError

    core.CustomEventHandler = CustomEventHandler

    fusion = types.ModuleType('adsk.fusion')

    def caster(cls):
        @staticmethod
        def cast(obj):
            return obj if isinstance(obj, cls) else None
        return cast

    class SketchLine:
        cast = caster(_Line)

    class SketchCircle:
        cast = caster(_Sketch)
        # cast returns None for anything that is not a circle

    class SketchArc:
        cast = caster(_Sketch)

    class SketchFeature:
        cast = caster(_SketchFeature)

    class Design:
        cast = caster(_Design)

    fusion.SketchLine = SketchLine
    fusion.SketchCircle = SketchCircle
    fusion.SketchArc = SketchArc
    fusion.SketchFeature = SketchFeature
    fusion.Design = Design
    fusion.FeatureOperations = types.SimpleNamespace(
        JoinFeatureOperation=1, CutFeatureOperation=2, IntersectFeatureOperation=3, NewBodyFeatureOperation=4
    )
    fusion.ExtentDirections = types.SimpleNamespace(
        PositiveExtentDirection=1, NegativeExtentDirection=2, SymmetricExtentDirection=3
    )
    fusion.FeatureExtentTypes = types.SimpleNamespace(
        OneSideFeatureExtentType=1,
        TwoSidesFeatureExtentType=2,
        SymmetricFeatureExtentType=3,
        AllFeatureExtentType=4,
    )
    fusion.ChamferTypes = types.SimpleNamespace(
        EqualDistanceChamferType=1, TwoDistancesChamferType=2
    )

    adsk = types.ModuleType('adsk')
    adsk.core = core
    adsk.fusion = fusion
    adsk.doEvents = lambda: None
    sys.modules['adsk'] = adsk
    sys.modules['adsk.core'] = core
    sys.modules['adsk.fusion'] = fusion


# --- the test ---------------------------------------------------------------
def _get(path):
    with urllib.request.urlopen('http://127.0.0.1:%d%s' % (PORT, path), timeout=10) as response:
        return json.loads(response.read().decode('utf-8'))


def _post(path, payload, token=None, origin=None):
    body = json.dumps(payload).encode('utf-8')
    request = urllib.request.Request(
        'http://127.0.0.1:%d%s' % (PORT, path), data=body, headers={'Content-Type': 'application/json'}
    )
    if token:
        request.add_header('X-Kerno-Token', token)
    if origin:
        request.add_header('Origin', origin)
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.loads(response.read().decode('utf-8'))


def main():
    import base64
    import shutil
    import tempfile

    lib_tmp = tempfile.mkdtemp(prefix='kerno-lib-selftest-')
    os.environ['KERNO_FUSION_LIBRARY_DIR'] = lib_tmp
    try:
        return _run_selftest(base64)
    finally:
        shutil.rmtree(lib_tmp, ignore_errors=True)


def _check_half_circle_arc(module):
    """The centre/radius fallback must put a half circle's mid at -R, not at -R*R."""
    curve = module.entity_geometry(_HalfCircleArc())
    if not curve or curve.get('kind') != 'arc':
        print('FAIL: a half-circle arc did not export: %r' % (curve,))
        return False
    mid = curve.get('mid') or []
    if abs(mid[0] + 12.75) > 1e-6 or abs(mid[1]) > 1e-6:
        print('FAIL: half-circle arc mid is %s, expected [-12.75, 0] (radius applied twice?)' % (mid,))
        return False
    print('arc fallback  half-circle mid=%s' % (mid,))
    return True


def _run_selftest(base64):
    _install_fake_adsk()
    os.environ['KERNO_BRIDGE_PORT'] = str(PORT)

    spec = importlib.util.spec_from_file_location('FusionKernoBridge', os.path.join(HERE, 'FusionKernoBridge.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    if not _check_half_circle_arc(module):
        return 1

    module.run(None)
    for _ in range(50):
        try:
            health = _get('/health')
            break
        except Exception:
            time.sleep(0.1)
    else:
        print('FAIL: the server never answered /health')
        return 1
    print('health        ok=%s port=%s' % (health.get('ok'), health.get('port')))

    token = module._bridge.token
    print('token         %s… (%d chars)' % (token[:6], len(token)))

    designs = _get('/designs')['designs']
    print('designs       %d listed: %s' % (len(designs), [item['name'] for item in designs]))
    if not designs:
        print('FAIL: no designs listed')
        return 1

    hub = _get('/designs?hub=1')
    print('hub           designs=%d truncated=%s cached=%s' % (len(hub.get('designs') or []), hub.get('truncated'), hub.get('cached')))
    if not hub.get('designs'):
        print('FAIL: the hub listing dropped the open design')
        return 1

    again = _get('/designs?hub=1')
    print('hub again     cached=%s' % again.get('cached'))
    if not again.get('cached'):
        print('FAIL: the hub was walked twice in a row')
        return 1

    started = _post('/export', {'designId': designs[0]['id']}, token)
    job_id = started.get('jobId')
    print('export        jobId=%s' % job_id)
    if not job_id:
        print('FAIL: no jobId')
        return 1

    job = {}
    for _ in range(100):
        job = _get('/job/' + job_id)
        if job.get('state') in ('done', 'failed'):
            break
        time.sleep(0.1)
    print('job           state=%s message=%s' % (job.get('state'), job.get('message')))
    if job.get('state') != 'done':
        return 1

    manifest = job.get('manifest') or {}
    steps = manifest.get('steps') or []
    kinds = [step.get('kind') for step in steps]
    print('manifest      version=%s steps=%d kinds=%s warnings=%d' % (manifest.get('version'), len(steps), kinds, len(manifest.get('warnings') or [])))
    if manifest.get('version') != 1 or kinds != ['sketch', 'feature', 'feature', 'feature']:
        print('FAIL: expected one sketch step then three feature steps, got %s' % kinds)
        return 1
    sketch = steps[0]
    curve_kinds = [curve.get('kind') for curve in sketch.get('curves') or []]
    print('sketch        curves=%s found=%s reason=%s' % (curve_kinds, sketch.get('found'), sketch.get('reason')))
    if curve_kinds != ['line', 'arc'] or sketch.get('reason'):
        print('FAIL: the arc was dropped or the sketch was flagged without cause')
        return 1
    extrude = steps[1]
    print('extrude       span=%s op=%s distance=%s profiles=%s' % (
        extrude.get('span'), extrude.get('operation'), extrude.get('distance'), extrude.get('profiles')))
    if extrude.get('type') != 'extrude' or not extrude.get('profiles'):
        print('FAIL: the extrude did not carry its profile')
        return 1
    blind = steps[2]
    print('blind extrude profiles=%s reason=%s' % (blind.get('profiles'), blind.get('reason')))
    if not blind.get('profiles'):
        print('FAIL: an extrude whose profile will not name its sketch lost its profile')
        return 1
    multi = steps[3]
    print('multi-region  profiles=%s reason=%s' % (len(multi.get('profiles') or []), multi.get('reason')))
    if len(multi.get('profiles') or []) != 2:
        print('FAIL: a multi-region extrude did not keep both profiles')
        return 1

    wrong = None
    try:
        _post('/export', {'designId': designs[0]['id']}, None, origin='https://evil.example')
    except urllib.error.HTTPError as error:
        wrong = error.code
    if wrong != 401:
        print('FAIL: a page from another origin was not refused (got %s)' % wrong)
        return 1
    print('auth          another page without the token refused (401)')

    _post('/export', {'designId': designs[0]['id']}, token, origin='https://evil.example')
    print('auth          another page with the token accepted')

    # --- library endpoints --------------------------------------------------
    scan_started = _post('/library/scan', {'includeOpen': True}, token)
    scan_id = scan_started.get('jobId')
    scan_job = {}
    for _ in range(100):
        scan_job = _get('/library/job/' + scan_id)
        if scan_job.get('state') in ('done', 'failed', 'cancelled'):
            break
        time.sleep(0.05)
    if scan_job.get('state') != 'done':
        print('FAIL: library scan failed: %s' % scan_job)
        return 1
    lib_state = _get('/library')
    lib_designs = list((lib_state.get('library') or {}).get('designs', {}).values())
    names = sorted(d['name'] for d in lib_designs)
    if 'Selftest Part' not in names or 'Legacy 10yr Box' not in names:
        print('FAIL: expected both open and legacy hub designs, got %s' % names)
        return 1
    open_item = next(d for d in lib_designs if d['name'] == 'Selftest Part')
    key = open_item['key']
    print('lib scan      count=%d names=%s key=%s' % (len(lib_designs), names, key))

    exp_started = _post(
        '/library/export',
        {'designIds': [open_item['designId']], 'formats': ['step', 'stl'], 'walkTimeline': True, 'overwrite': True},
        token,
    )
    exp_id = exp_started.get('jobId')
    exp_job = {}
    for _ in range(100):
        exp_job = _get('/library/job/' + exp_id)
        if exp_job.get('state') in ('done', 'failed', 'cancelled'):
            break
        time.sleep(0.05)
    if exp_job.get('state') != 'done':
        print('FAIL: library export failed: %s' % exp_job)
        return 1

    from urllib.parse import quote
    with urllib.request.urlopen('http://127.0.0.1:%d/library/file?key=%s&file=model.step' % (PORT, quote(key)), timeout=10) as resp:
        step_bytes = resp.read()
    if step_bytes != b'FAKE-STEP-DATA':
        print('FAIL: unexpected model.step content: %r' % step_bytes)
        return 1

    with urllib.request.urlopen('http://127.0.0.1:%d/library/file?key=%s&file=dump.json' % (PORT, quote(key)), timeout=10) as resp:
        dump_data = json.loads(resp.read().decode('utf-8'))
    if dump_data.get('version') != 2 or dump_data.get('kind') != 'kerno-fusion-dump':
        print('FAIL: unexpected dump.json header: %r' % dump_data.get('version'))
        return 1
    if not dump_data.get('sketches') or not dump_data.get('components'):
        print('FAIL: dump.json missing sketches or components')
        return 1
    print('lib dump v2   sketches=%d components=%d timeline=%d' % (
        len(dump_data.get('sketches') or []),
        len(dump_data.get('components') or []),
        len(dump_data.get('timeline') or []),
    ))

    thumb_b64 = base64.b64encode(b'\x89PNG\r\n\x1a\nFAKEPNG').decode('ascii')
    thumb_res = _post('/library/thumbnail', {'key': key, 'dataBase64': thumb_b64}, token)
    if not (thumb_res.get('entry') or {}).get('hasThumb'):
        print('FAIL: thumbnail did not persist: %s' % thumb_res)
        return 1

    lib_after = _get('/library')['library']
    entry_after = lib_after['designs'][key]
    print('lib export    step=%d total=%d totalLib=%d bodies=%d allExported=%s' % (
        entry_after['stepBytes'], entry_after['totalBytes'], lib_after['totalBytes'], entry_after['bodyCount'], entry_after.get('allBodiesExported')
    ))
    if not entry_after['hasStep'] or not entry_after['hasManifest'] or not entry_after.get('hasDump') or entry_after['bodyCount'] != 2 or not entry_after.get('allBodiesExported'):
        print('FAIL: exported library entry incomplete: %s' % entry_after)
        return 1
    if _APP.design.rootComponent.hiddenBody.isLightBulbOn is not False:
        print('FAIL: hidden body visibility was not restored after STEP export')
        return 1

    del_res = _post('/library/delete', {'keys': [d['key'] for d in lib_designs]}, token)
    if (del_res.get('library') or {}).get('designCount') != 0:
        print('FAIL: delete did not clear library: %s' % del_res)
        return 1
    print('lib delete    ok=True')

    module.stop(None)
    print('OK: the bridge answers, lists, exports, and guards the port')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception:
        import traceback
        traceback.print_exc()
        sys.exit(1)
