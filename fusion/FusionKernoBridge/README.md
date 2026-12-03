# Fusion 360 → Kerno Bridge

An add-in that runs inside Fusion 360 and answers Kerno on `http://127.0.0.1:8765`. It lists
the designs Fusion can see across your hubs and projects, exports your local archive, and
walks a design's timeline so Kerno can replay it step by step.

## Install

1. Copy this whole folder to:
   `%APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns\FusionKernoBridge`
   (macOS: `~/Library/Application Support/Autodesk/Autodesk Fusion 360/API/AddIns/FusionKernoBridge`)
2. Restart Fusion 360.
3. **Utilities → Add-Ins → Scripts and Add-Ins → Add-Ins tab → Kerno Bridge → Run.**
   Tick *Run on Startup* so you never do this again.
4. Fusion's Text Commands panel prints the port and the token. The first run writes
   `token.txt` in this folder; that is the token (localhost, LAN, and `mycad.space` connect
   automatically without needing to paste it).
5. In Kerno: open **My Fusion Library** and connect.

## Local Archive Folder

By default the bridge writes exports to `~/kerno-fusion-library` (configurable via
`KERNO_FUSION_LIBRARY_DIR` or Settings → Fusion Bridge). Any older
`%LOCALAPPDATA%\gcad-fusion-library` folder is left untouched as a backup.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | No token needed. Says the bridge is running and reports build/library info. |
| GET | `/designs` | Open documents first, then cloud `.f3d` files. |
| POST | `/export` | `{ "designId": "file:…" }` → `{ "jobId": "…" }`. Returns at once. |
| GET | `/job/<id>` | `state`: queued / running / done / failed, plus the manifest when done. |

Set `KERNO_BRIDGE_PORT` (or legacy `GCAD_BRIDGE_PORT`) before starting Fusion to move it off 8765.
