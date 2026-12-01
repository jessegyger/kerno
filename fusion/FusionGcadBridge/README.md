# Fusion 360 → gcad bridge

An add-in that runs inside Fusion and answers gcad on `http://127.0.0.1:8765`. It lists
the designs Fusion can see, walks a chosen design's timeline, and hands gcad a manifest
it can replay one step at a time.

## Install

1. Copy this whole folder to:
   `%APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns\FusionGcadBridge`
   (macOS: `~/Library/Application Support/Autodesk/Autodesk Fusion 360/API/AddIns/FusionGcadBridge`)
2. Restart Fusion.
3. **Utilities → Add-Ins → Scripts and Add-Ins → Add-Ins tab → GCAD Bridge → Run.**
   Tick *Run on Startup* so you never do this again.
4. Fusion's Text Commands panel prints the port and the token. The first run writes
   `token.txt` in this folder; that is the token.
5. In gcad: **File → Fusion Import…**, paste the token, press **Connect**.

## What it sends

A manifest, `version: 1`. Every number is millimetres (Fusion's API works in
centimetres; the conversion happens here, once). Sketch curves are 2D in the sketch's
own frame; the sketch's 3D frame comes with them so gcad does not have to guess it.

| Fusion step | gcad command | Notes |
| --- | --- | --- |
| Sketch | `sketch.create` + one command per line, arc, or circle | Splines, text, and projected edges are not read yet |
| Extrude | `solid.extrude` | New / join / cut. One side, symmetric, two sides |
| Fillet | `solid.fillet` | Edges matched to gcad geometry by their midpoint |
| Chamfer | `solid.chamfer` | Equal distance only |
| Everything else | reported, never faked | Shell, hole, patterns, loft, sweep, thread, components… |

A step that cannot be translated is sent with a `reason`, so gcad shows it as a skipped
row with the reason on it instead of quietly building the wrong part.

## Honest limits

* **One component only.** An assembly's `Insert Component` steps are reported as
  unsupported. gcad is a single-part document.
* **The design has to be open** in Fusion for the export to read it, unless this
  Fusion build lets the add-in open a cloud file. If it does not, the job fails with a
  message saying to open it first.
* **`/designs` walks your cloud hub** (up to 40 folders, three deep). On a large hub
  that takes a few seconds.
* **Any page can reach a localhost port.** The token is what stops it: every request
  needs `X-GCAD-Token` matching `token.txt`. Delete `token.txt` to rotate the token,
  then paste the new one in gcad.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | No token needed. Says the bridge is running. |
| GET | `/designs` | Open documents first, then cloud `.f3d` files. |
| POST | `/export` | `{ "designId": "file:…" }` → `{ "jobId": "…" }`. Returns at once. |
| GET | `/job/<id>` | `state`: queued / running / done / failed, plus the manifest when done. |

Set `GCAD_BRIDGE_PORT` before starting Fusion to move it off 8765.
