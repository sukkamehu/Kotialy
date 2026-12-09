import asyncio
import dataclasses
import enum
import json
import logging
import os
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from aiohttp import web

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [ROBOROCK-BRIDGE] %(levelname)s %(message)s",
)
logger = logging.getLogger("roborock-bridge")

DATA_DIR = Path(os.environ.get("ROBOROCK_DATA_DIR", "/data"))
SESSION_FILE = DATA_DIR / "roborock_session.json"
DEFAULT_LOCAL_IP = os.environ.get("ROBOROCK_LOCAL_IP", "192.168.68.81")
PORT = int(os.environ.get("PORT", "3002"))

# Finnish state mappings (Roborock V1 standard state codes)
STATE_MAP_FI = {
    1: "Käynnistyy",
    2: "Latausvalmis / Lepotila",
    3: "Valmiustila",
    4: "Kaukosäätö",
    5: "Siivoaa",
    6: "Palaa telakkaan",
    7: "Manuaalitila",
    8: "Lataa telakassa",
    9: "Latausvirhe",
    10: "Tauolla",
    11: "Pistesiivous",
    12: "Virhetila",
    13: "Sammutetaan",
    14: "Päivittää ohjelmistoa",
    15: "Telakoituu",
    16: "Siirtyy kohteeseen",
    17: "Aluesiivous",
    18: "Huonesiivous",
    22: "Tyhjentää pölysäiliötä",
    23: "Pesee moppeja",
    26: "Siirtyy pesemään moppeja",
    28: "Kuivaa moppeja",
    29: "Kartoittaa",
    100: "Telakassa (akku täynnä)",
    101: "Laite offline",
}

ERROR_MAP_FI = {
    0: None,
    1: "LiDAR-tutka jumissa",
    2: "Puskuri jumissa",
    3: "Pyörät ilmassa",
    4: "Putoamisanturi likainen",
    5: "Pääharja jumissa",
    6: "Sivuharja jumissa",
    7: "Pääpyörä jumissa",
    8: "Imuri jumissa esteessä",
    9: "Pölysäiliö puuttuu",
    10: "Suodatin likainen tai märkä",
    11: "Magneettikenttä havaittu",
    12: "Akku vähissä",
    13: "Latausongelma",
    14: "Akkuvirhe",
    15: "Seinäanturi likainen",
    16: "Imuri kaltevalla pinnalla",
    17: "Sivuharjamoduulin virhe",
    18: "Imuturbiinin virhe",
    19: "Telakan latauskontaktit likaiset",
    21: "LiDAR-paineanturi laukes",
    22: "Telakointianturi likainen",
    23: "Telakan signaali estynyt",
    24: "Kielletty alue havaittu",
    27: "VibraRise / moppi jumissa",
    28: "Imuri matolla",
    29: "Suodatin tukossa",
}

DOCK_ERROR_MAP_FI = {
    0: None,
    34: "Telakan puhdasvesisäiliö tyhjä tai puuttuu",
    38: "Telakan puhdasvesisäiliö tyhjä",
    39: "Telakan likavesisäiliö täynnä tai puuttuu",
    42: "Telakan puhdistusalusta tukossa / huoltotarve",
    44: "Telakan pölypussi puuttuu tai täynnä",
    46: "Likavesisäiliö täynnä",
    53: "Pesuaine loppu",
}


def to_plain(obj: Any) -> Any:
    """Safely convert dataclasses, enums, and nested objects to JSON-serializable primitives."""
    if obj is None or isinstance(obj, (str, int, float, bool)):
        return obj
    if isinstance(obj, enum.Enum):
        return obj.value
    if dataclasses.is_dataclass(obj):
        return {k: to_plain(v) for k, v in dataclasses.asdict(obj).items()}
    if hasattr(obj, "as_dict") and callable(obj.as_dict):
        try:
            return to_plain(obj.as_dict())
        except Exception:
            pass
    if isinstance(obj, dict):
        return {str(k): to_plain(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple, set)):
        return [to_plain(v) for v in obj]
    if hasattr(obj, "__dict__"):
        return {
            k: to_plain(v)
            for k, v in vars(obj).items()
            if not k.startswith("_") and not callable(v)
        }
    return str(obj)


def enum_int(val: Any, default: int = 0) -> int:
    if val is None:
        return default
    if isinstance(val, enum.Enum):
        val = val.value
    try:
        return int(val)
    except Exception:
        return default


def enum_name(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, enum.Enum):
        return val.name
    return str(val)


class RoborockBridge:
    def __init__(self) -> None:
        self.email: Optional[str] = None
        self.user_data: Any = None
        self.base_url: Optional[str] = None
        self.pending_web_api: Any = None
        self.pending_email: Optional[str] = None

        self.device_manager: Any = None
        self.device: Any = None
        self.v1: Any = None
        self.home_data: Any = None
        self.legacy_client: Any = None

        self.connected: bool = False
        self.last_updated: Optional[int] = None
        self.last_error: Optional[str] = None
        self.last_consumables_ts: float = 0.0
        self.last_rooms_ts: float = 0.0
        self._lock = asyncio.Lock()

        self.cached_device: Dict[str, Any] = {}
        self.cached_status: Dict[str, Any] = {}
        self.cached_consumables: Dict[str, Any] = {}
        self.cached_rooms: List[Dict[str, Any]] = []

    def _load_session_file(self) -> Optional[Dict[str, Any]]:
        try:
            if SESSION_FILE.exists():
                return json.loads(SESSION_FILE.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.warning("Failed to read session file: %s", exc)
        return None

    def _save_session_file(self, email: str, user_data: Any, base_url: Optional[str]) -> None:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        payload = {
            "email": email,
            "base_url": base_url,
            "user_data": to_plain(user_data),
            "saved_at": int(time.time() * 1000),
        }
        SESSION_FILE.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        try:
            os.chmod(SESSION_FILE, 0o600)
        except Exception:
            pass

    async def startup(self) -> None:
        saved = self._load_session_file()
        if saved and saved.get("email") and saved.get("user_data"):
            logger.info("Restoring Roborock session for %s", saved["email"])
            try:
                self.email = saved["email"]
                self.base_url = saved.get("base_url")
                self.user_data = self._deserialize_user_data(saved["user_data"])
                await self._connect_devices()
            except Exception as exc:
                self.last_error = f"Istunnon palautus epäonnistui: {exc}"
                logger.exception("Session restore failed")

    def _deserialize_user_data(self, raw: Dict[str, Any]) -> Any:
        from roborock.data import UserData  # type: ignore

        if hasattr(UserData, "from_dict"):
            return UserData.from_dict(raw)
        return UserData(**raw)

    async def request_code(self, email: str) -> Dict[str, Any]:
        from roborock.web_api import RoborockApiClient  # type: ignore

        clean_email = email.strip()
        if not clean_email or "@" not in clean_email:
            raise ValueError("Anna kelvollinen Roborock-sähköpostiosoite.")

        web_api = RoborockApiClient(username=clean_email)
        if hasattr(web_api, "request_code_v4"):
            try:
                await web_api.request_code_v4()
            except Exception as v4_err:
                logger.info("request_code_v4 fallback (%s), trying request_code()", v4_err)
                await web_api.request_code()
        else:
            await web_api.request_code()

        self.pending_web_api = web_api
        self.pending_email = clean_email
        logger.info("Verification code requested for %s", clean_email)
        return {"ok": True, "email": clean_email}

    async def verify_code(self, email: str, code: str) -> Dict[str, Any]:
        from roborock.web_api import RoborockApiClient  # type: ignore

        clean_email = (email or self.pending_email or "").strip()
        clean_code = str(code or "").strip()
        if not clean_email or not clean_code:
            raise ValueError("Sähköposti ja 6-numeroinen koodi vaaditaan.")

        web_api = (
            self.pending_web_api
            if (self.pending_web_api and self.pending_email == clean_email)
            else RoborockApiClient(username=clean_email)
        )

        user_data = None
        if hasattr(web_api, "code_login_v4"):
            try:
                user_data = await web_api.code_login_v4(clean_code)
            except Exception as v4_err:
                logger.info("code_login_v4 fallback (%s), trying code_login()", v4_err)
                user_data = await web_api.code_login(clean_code)
        else:
            user_data = await web_api.code_login(clean_code)

        base_url = None
        try:
            bu = getattr(web_api, "base_url", None)
            if asyncio.iscoroutine(bu):
                base_url = await bu
            elif callable(bu):
                res = bu()
                base_url = await res if asyncio.iscoroutine(res) else res
            elif isinstance(bu, str):
                base_url = bu
        except Exception:
            base_url = None

        self.email = clean_email
        self.user_data = user_data
        self.base_url = base_url
        self.pending_web_api = None
        self.pending_email = None
        self._save_session_file(clean_email, user_data, base_url)
        logger.info("Roborock login succeeded for %s (base_url=%s)", clean_email, base_url)

        await self._connect_devices()
        return self.get_payload()

    async def logout(self) -> Dict[str, Any]:
        async with self._lock:
            await self._close_connections()
            self.email = None
            self.user_data = None
            self.base_url = None
            self.connected = False
            self.cached_device = {}
            self.cached_status = {}
            self.cached_consumables = {}
            self.cached_rooms = []
            self.last_error = None
            if SESSION_FILE.exists():
                SESSION_FILE.unlink()
        return {"ok": True}

    async def _close_connections(self) -> None:
        if self.device_manager is not None:
            for m in ("close", "async_release", "disconnect"):
                fn = getattr(self.device_manager, m, None)
                if callable(fn):
                    try:
                        res = fn()
                        if asyncio.iscoroutine(res):
                            await res
                    except Exception:
                        pass
                    break
            self.device_manager = None
        self.device = None
        self.v1 = None

    async def _connect_devices(self) -> None:
        async with self._lock:
            await self._close_connections()
            if not self.email or not self.user_data:
                return

            from roborock.devices.device_manager import UserParams, create_device_manager  # type: ignore

            kwargs: Dict[str, Any] = {
                "username": self.email,
                "user_data": self.user_data,
            }
            if self.base_url:
                kwargs["base_url"] = self.base_url

            user_params = UserParams(**kwargs)
            self.device_manager = await create_device_manager(user_params)
            devices = await self.device_manager.get_devices()
            logger.info("Discovered %d Roborock device(s)", len(devices))

            if not devices:
                self.last_error = "Tililtä ei löytynyt Roborock-laitteita."
                self.connected = False
                return

            # Prefer V1 vacuum device (Saros 20 Sonic etc.)
            chosen = None
            for d in devices:
                if getattr(d, "v1_properties", None) is not None:
                    chosen = d
                    break
            if chosen is None:
                chosen = devices[0]

            self.device = chosen
            self.v1 = getattr(chosen, "v1_properties", None)
            self.connected = True
            self.last_error = None

            dev_info = getattr(chosen, "device_info", None)
            product = getattr(chosen, "product", None)
            self.cached_device = {
                "duid": getattr(chosen, "duid", None) or getattr(dev_info, "duid", None),
                "name": getattr(chosen, "name", None) or "Roborock Saros 20 Sonic",
                "model": getattr(product, "model", None) or getattr(dev_info, "model", None) or "Roborock Saros 20 Sonic",
                "productName": getattr(product, "name", None) or getattr(chosen, "name", None),
                "firmware": getattr(dev_info, "fv", None) or getattr(chosen, "fv", None),
                "localIp": DEFAULT_LOCAL_IP,
                "online": bool(getattr(dev_info, "online", True)),
                "traits": [a for a in dir(self.v1) if not a.startswith("_")] if self.v1 else [],
            }
            logger.info("Active Roborock device: %s", self.cached_device)

        await self.refresh(force_full=True)

    async def refresh(self, force_full: bool = False) -> Dict[str, Any]:
        if not self.device or not self.v1:
            return self.get_payload()

        async with self._lock:
            now = time.time()
            try:
                # 1. Status trait
                status_trait = getattr(self.v1, "status", None)
                if status_trait is not None:
                    await status_trait.refresh()
                    self._parse_status(status_trait)

                # 2. Consumables (every 5 min or forced)
                if force_full or (now - self.last_consumables_ts) > 300:
                    cons_trait = getattr(self.v1, "consumables", None)
                    if cons_trait is not None:
                        try:
                            await cons_trait.refresh()
                            self._parse_consumables(cons_trait)
                            self.last_consumables_ts = now
                        except Exception as c_err:
                            logger.debug("Consumables refresh warning: %s", c_err)

                # 3. Rooms (every 5 min or forced)
                if force_full or not self.cached_rooms or (now - self.last_rooms_ts) > 300:
                    await self._refresh_rooms()
                    self.last_rooms_ts = now

                self.connected = True
                self.last_updated = int(time.time() * 1000)
                self.last_error = None
            except Exception as exc:
                self.last_error = str(exc)
                logger.warning("Roborock refresh failed: %s", exc)

        return self.get_payload()

    def _parse_status(self, st: Any) -> None:
        raw = to_plain(st)
        state_code = enum_int(getattr(st, "state", raw.get("state")), 0)
        error_code = enum_int(getattr(st, "error_code", raw.get("error_code")), 0)
        dock_error_code = enum_int(getattr(st, "dock_error_status", raw.get("dock_error_status")), 0)
        battery = enum_int(getattr(st, "battery", raw.get("battery")), 0)

        clean_area_raw = getattr(st, "clean_area", raw.get("clean_area"))
        clean_area_m2 = None
        if clean_area_raw is not None:
            try:
                val = float(clean_area_raw)
                clean_area_m2 = round(val / 1_000_000, 1) if val > 1000 else round(val, 1)
            except Exception:
                pass

        clean_time_raw = getattr(st, "clean_time", raw.get("clean_time"))
        clean_time_min = None
        if clean_time_raw is not None:
            try:
                clean_time_min = round(float(clean_time_raw) / 60.0)
            except Exception:
                pass

        in_cleaning = bool(getattr(st, "in_cleaning", raw.get("in_cleaning", 0))) or state_code in (5, 11, 17, 18)
        in_returning = bool(getattr(st, "in_returning", raw.get("in_returning", 0))) or state_code in (6, 15, 26)
        is_charging = state_code in (8, 100)
        is_paused = state_code == 10
        is_docked = state_code in (2, 8, 22, 23, 28, 100)

        self.cached_status = {
            "stateCode": state_code,
            "stateName": enum_name(getattr(st, "state", None)) or str(state_code),
            "stateFi": STATE_MAP_FI.get(state_code, f"Tila {state_code}"),
            "battery": battery,
            "errorCode": error_code,
            "errorName": enum_name(getattr(st, "error_code", None)) if error_code else None,
            "errorFi": ERROR_MAP_FI.get(error_code, f"Virhekoodi {error_code}") if error_code else None,
            "dockErrorCode": dock_error_code,
            "dockErrorFi": DOCK_ERROR_MAP_FI.get(dock_error_code, f"Telakkavirhe {dock_error_code}") if dock_error_code else None,
            "fanPower": enum_int(getattr(st, "fan_power", raw.get("fan_power")), 102),
            "waterBoxMode": enum_int(getattr(st, "water_box_mode", raw.get("water_box_mode")), 202),
            "mopMode": enum_int(getattr(st, "mop_mode", raw.get("mop_mode")), 300),
            "inCleaning": in_cleaning,
            "inReturning": in_returning,
            "isCharging": is_charging,
            "isPaused": is_paused,
            "isDocked": is_docked,
            "cleanAreaM2": clean_area_m2,
            "cleanTimeMin": clean_time_min,
            "waterShortage": bool(getattr(st, "water_shortage_status", raw.get("water_shortage_status", 0))),
            "chargeStatus": enum_int(getattr(st, "charge_status", raw.get("charge_status")), 0),
        }

    def _parse_consumables(self, c: Any) -> None:
        raw = to_plain(c)

        def calc_pct(work_sec: Any, max_hours: float) -> Dict[str, Any]:
            if work_sec is None:
                return {"pct": None, "leftHours": None}
            try:
                used_h = float(work_sec) / 3600.0
                left_h = max(0.0, max_hours - used_h)
                pct = max(0, min(100, round((left_h / max_hours) * 100)))
                return {"pct": pct, "leftHours": round(left_h)}
            except Exception:
                return {"pct": None, "leftHours": None}

        main_b = calc_pct(getattr(c, "main_brush_work_time", raw.get("main_brush_work_time")), 300.0)
        side_b = calc_pct(getattr(c, "side_brush_work_time", raw.get("side_brush_work_time")), 200.0)
        filt = calc_pct(getattr(c, "filter_work_time", raw.get("filter_work_time")), 150.0)
        sens = calc_pct(getattr(c, "sensor_dirty_time", raw.get("sensor_dirty_time")), 30.0)

        self.cached_consumables = {
            "mainBrushPct": main_b["pct"],
            "mainBrushLeftHours": main_b["leftHours"],
            "sideBrushPct": side_b["pct"],
            "sideBrushLeftHours": side_b["leftHours"],
            "filterPct": filt["pct"],
            "filterLeftHours": filt["leftHours"],
            "sensorDirtyPct": sens["pct"],
            "sensorDirtyLeftHours": sens["leftHours"],
        }

    async def _refresh_rooms(self) -> None:
        rooms: List[Dict[str, Any]] = []
        # Strategy A: v1.home or v1.rooms trait in python-roborock v3/v4
        for trait_name in ("home", "rooms", "maps"):
            trait = getattr(self.v1, trait_name, None)
            if trait is None:
                continue
            try:
                if hasattr(trait, "refresh") and callable(trait.refresh):
                    await trait.refresh()
                # Check common attributes containing named room mappings
                for attr in ("current_map_data", "room_map", "rooms", "home_map_info"):
                    val = getattr(trait, attr, None)
                    if not val:
                        continue
                    if isinstance(val, dict):
                        for seg_id, room_obj in val.items():
                            r_name = getattr(room_obj, "name", None) or (
                                room_obj.get("name") if isinstance(room_obj, dict) else str(room_obj)
                            )
                            try:
                                sid = int(getattr(room_obj, "segment_id", seg_id))
                            except Exception:
                                continue
                            rooms.append({"id": sid, "name": str(r_name)})
                    elif isinstance(val, list):
                        for room_obj in val:
                            sid = getattr(room_obj, "segment_id", None) or getattr(room_obj, "id", None)
                            r_name = getattr(room_obj, "name", None)
                            if sid is not None and r_name:
                                rooms.append({"id": int(sid), "name": str(r_name)})
                if rooms:
                    break
            except Exception as r_err:
                logger.debug("Room trait %s skipped: %s", trait_name, r_err)

        # Strategy B: fallback to raw get_room_mapping command
        if not rooms:
            cmd_trait = getattr(self.v1, "command", None)
            if cmd_trait is not None:
                try:
                    mapping = await cmd_trait.send("get_room_mapping")
                    if isinstance(mapping, list):
                        for idx, entry in enumerate(mapping):
                            if isinstance(entry, list) and len(entry) >= 1:
                                sid = int(entry[0])
                                rooms.append({"id": sid, "name": f"Huone {idx + 1} (#{sid})"})
                except Exception as m_err:
                    logger.debug("get_room_mapping fallback skipped: %s", m_err)

        # Deduplicate by segment id
        seen = set()
        deduped = []
        for r in rooms:
            if r["id"] not in seen:
                seen.add(r["id"])
                deduped.append(r)
        if deduped:
            self.cached_rooms = deduped

    async def execute_command(self, command: str, params: Any = None) -> Dict[str, Any]:
        if command == "refresh":
            return await self.refresh(force_full=True)

        if not self.device or not self.v1:
            raise RuntimeError("Roborock ei ole yhdistetty. Kirjaudu ensin sisään asetuksista.")

        cmd_trait = getattr(self.v1, "command", None)
        if cmd_trait is None:
            raise RuntimeError("Laitteen komentorajapinta (v1_properties.command) ei ole käytettävissä.")

        cmd_map = {
            "start": ("app_start", None),
            "pause": ("app_pause", None),
            "stop": ("app_stop", None),
            "home": ("app_charge", None),
            "find": ("find_me", None),
            "empty_dustbin": ("app_start_collect_dust", None),
            "wash_mop": ("app_start_wash", None),
            "stop_wash": ("app_stop_wash", None),
        }

        async with self._lock:
            if command in cmd_map:
                rpc_name, default_params = cmd_map[command]
                res = await cmd_trait.send(rpc_name, params if params is not None else default_params)
            elif command == "segment_clean":
                segments = params.get("segments", []) if isinstance(params, dict) else (params or [])
                segments = [int(s) for s in segments]
                if not segments:
                    raise ValueError("Valitse vähintään yksi huone siivottavaksi.")
                repeat = int(params.get("repeat", 1)) if isinstance(params, dict) else 1
                res = await cmd_trait.send(
                    "app_segment_clean",
                    [{"segments": segments, "repeat": max(1, min(3, repeat))}],
                )
            elif command == "set_fan_power":
                level = int(params.get("level") if isinstance(params, dict) else params)
                res = await cmd_trait.send("set_custom_mode", [level])
            elif command == "set_water_box":
                level = int(params.get("level") if isinstance(params, dict) else params)
                res = await cmd_trait.send("set_water_box_custom_mode", [level])
            elif command == "set_mop_mode":
                level = int(params.get("level") if isinstance(params, dict) else params)
                res = await cmd_trait.send("set_mop_mode", [level])
            else:
                raise ValueError(f"Tuntematon komento: {command}")

        logger.info("Executed Roborock command '%s' -> %s", command, res)
        await asyncio.sleep(1.0)
        await self.refresh(force_full=False)
        return {"ok": True, "command": command, "result": to_plain(res), "state": self.get_payload()}

    def get_payload(self) -> Dict[str, Any]:
        return {
            "authenticated": bool(self.email and self.user_data),
            "email": self.email,
            "connected": self.connected,
            "device": self.cached_device or None,
            "status": self.cached_status or None,
            "consumables": self.cached_consumables or None,
            "rooms": self.cached_rooms,
            "lastUpdated": self.last_updated,
            "error": self.last_error,
        }


bridge = RoborockBridge()


async def poll_loop() -> None:
    while True:
        try:
            if bridge.device and bridge.v1:
                await bridge.refresh(force_full=False)
            elif bridge.email and bridge.user_data and not bridge.connected:
                await bridge._connect_devices()
        except Exception as exc:
            logger.debug("Poll loop error: %s", exc)
        is_active = bool((bridge.cached_status or {}).get("inCleaning"))
        await asyncio.sleep(12 if is_active else 30)


async def handle_health(_request: web.Request) -> web.Response:
    return web.json_response({"ok": True, "authenticated": bool(bridge.email), "connected": bridge.connected})


async def handle_status(_request: web.Request) -> web.Response:
    return web.json_response(bridge.get_payload())


async def handle_request_code(request: web.Request) -> web.Response:
    try:
        body = await request.json()
        res = await bridge.request_code(body.get("email", ""))
        return web.json_response(res)
    except Exception as exc:
        logger.warning("request-code failed: %s", exc)
        return web.json_response({"ok": False, "error": str(exc)}, status=400)


async def handle_verify_code(request: web.Request) -> web.Response:
    try:
        body = await request.json()
        res = await bridge.verify_code(body.get("email", ""), body.get("code", ""))
        return web.json_response({"ok": True, "roborock": res})
    except Exception as exc:
        logger.warning("verify-code failed: %s", exc)
        return web.json_response({"ok": False, "error": str(exc)}, status=400)


async def handle_logout(_request: web.Request) -> web.Response:
    res = await bridge.logout()
    return web.json_response(res)


async def handle_command(request: web.Request) -> web.Response:
    try:
        body = await request.json()
        res = await bridge.execute_command(body.get("command", ""), body.get("params"))
        return web.json_response(res)
    except Exception as exc:
        logger.warning("command failed: %s", exc)
        return web.json_response({"ok": False, "error": str(exc)}, status=400)


async def on_startup(app: web.Application) -> None:
    await bridge.startup()
    app["poll_task"] = asyncio.create_task(poll_loop())


async def on_cleanup(app: web.Application) -> None:
    task = app.get("poll_task")
    if task:
        task.cancel()
    await bridge._close_connections()


def main() -> None:
    app = web.Application()
    app.router.add_get("/health", handle_health)
    app.router.add_get("/status", handle_status)
    app.router.add_post("/auth/request-code", handle_request_code)
    app.router.add_post("/auth/verify-code", handle_verify_code)
    app.router.add_post("/auth/logout", handle_logout)
    app.router.add_post("/command", handle_command)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    web.run_app(app, host="0.0.0.0", port=PORT)


if __name__ == "__main__":
    main()
