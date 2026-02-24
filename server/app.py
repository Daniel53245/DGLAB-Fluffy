import logging, asyncio, time
from bleak import BleakClient
from typing import Tuple
import pydglab.model_v2 as model_v2
import pydglab.model_v3 as model_v3
from pydglab.uuid import *
import pydglab.bthandler_v2 as v2
import pydglab.bthandler_v3 as v3
from pydglab.service import dglab, dglab_v3
import fastapi
import asyncio
import logging
import multiprocessing
from typing import Optional, Dict, Any, List, Tuple
import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException,Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from bleak import BleakClient
# ------------------- FastAPI server -------------------

app = FastAPI(title="DGLAB Local API")

# allow your JS dev server (adjust as needed)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Single active session (start simple)
_session_lock = asyncio.Lock()
_device: dglab | dglab_v3 | None = None
_device_version: str | None = None  # "v2" or "v3"


# ---- request models ----
class ConnectReq(BaseModel):
    version: str = "v2"     # "v2" or "v3"
    address: str | None = None

class StrengthReq(BaseModel):
    a: int
    b: int

class WaveReq(BaseModel):
    ax: int
    ay: int
    az: int
    bx: int
    by: int
    bz: int


def _require_connected():
    if _device is None:
        raise HTTPException(status_code=400, detail="Not connected")


def _snapshot() -> dict:
    # turn your internal object state into JSON-friendly dict
    if _device is None:
        return {"connected": False, "version": None, "address": None}

    # v2 has ChannelA.waveX/Y/Z; v3 has different structures, but we can still expose basics
    base = {
        "connected": True,
        "version": _device_version,
        "address": getattr(_device, "address", None),
    }

    coy = _device.coyote
    # defensive reads (some may be None during init)
    base["battery"] = getattr(coy, "Battery", None)
    base["strengthA"] = getattr(getattr(coy, "ChannelA", None), "strength", None)
    base["strengthB"] = getattr(getattr(coy, "ChannelB", None), "strength", None)

    # wave fields (v2)
    chA = getattr(coy, "ChannelA", None)
    chB = getattr(coy, "ChannelB", None)
    for prefix, ch in [("A", chA), ("B", chB)]:
        if ch is None:
            continue
        if hasattr(ch, "waveX"):
            base[f"wave{prefix}"] = {"x": ch.waveX, "y": ch.waveY, "z": ch.waveZ}

    return base


@app.get("/api/scan")
async def api_scan(version: str = "v2"):
    """
    Scan for devices.
    """
    if version == "v2":
        devices = await v2.scan()
    elif version == "v3":
        devices = await v3.scan()
    else:
        raise HTTPException(status_code=400, detail="version must be v2 or v3")

    return [{"address": addr, "rssi": rssi} for addr, rssi in devices]


@app.post("/api/connect")
async def api_connect(req: ConnectReq):
    """
    Connect to a device. If address is None, auto-scan + pick best.
    """
    global _device, _device_version
    async with _session_lock:
        # close existing
        if _device is not None:
            await _device.close()
            _device = None
            _device_version = None

        version = req.version.lower()
        if version not in ("v2", "v3"):
            raise HTTPException(status_code=400, detail="version must be v2 or v3")

        if version == "v2":
            obj = dglab(address=req.address)
        else:
            obj = dglab_v3(address=req.address)

        try:
            _device = await obj.create()
            _device_version = version
        except Exception as e:
            _device = None
            _device_version = None
            raise HTTPException(status_code=500, detail=str(e))

        return _snapshot()


@app.post("/api/disconnect")
async def api_disconnect():
    global _device, _device_version
    async with _session_lock:
        if _device is not None:
            await _device.close()
        _device = None
        _device_version = None
    return {"ok": True}


@app.get("/api/status")
async def api_status():
    return _snapshot()


@app.post("/api/strength")
async def api_strength(req: StrengthReq):
    """
    Set both strengths (UI range 0-200).
    """
    _require_connected()

    a = max(0, min(200, int(req.a)))
    b = max(0, min(200, int(req.b)))

    async with _session_lock:
        _require_connected()
        # use your sync method to avoid the channel-type bug
        await _device.set_strength_sync(a, b)

        # optionally refresh from device (costs BLE reads)
        # await _device.get_strength()

    return _snapshot()


@app.post("/api/wave")
async def api_wave(req: WaveReq):
    """
    Set both waves.
    """
    _require_connected()
    async with _session_lock:
        _require_connected()
        await _device.set_wave_sync(req.ax, req.ay, req.az, req.bx, req.by, req.bz)
    return _snapshot()


@app.post("/api/stop")
async def api_stop():
    """
    Panic button: set strengths to 0.
    """
    _require_connected()
    async with _session_lock:
        _require_connected()
        await _device.set_strength_sync(0, 0)
    return _snapshot()

@app.post("/api/shutdown")
async def api_shutdown(request: Request):
    """
    Gracefully stop device + shut down server.
    """
    global _device, _device_version

    async with _session_lock:
        # Stop device safely
        if _device is not None:
            try:
                await _device.set_strength_sync(0, 0)
            except Exception:
                pass

            try:
                await _device.close()
            except Exception:
                pass

        _device = None
        _device_version = None

    # Tell Uvicorn to exit (works when workers=1)
    request.app.state.server.should_exit = True

    return {"ok": True, "message": "Server shutting down"}

if __name__ == "__main__":
    multiprocessing.freeze_support()

    config = uvicorn.Config(app, host="127.0.0.1", port=3000, reload=False, workers=1)
    server = uvicorn.Server(config)

    app.state.server = server  # <-- THIS is what your endpoint expects

    server.run()