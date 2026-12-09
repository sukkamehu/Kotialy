import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../lib/api';

export interface RoborockDeviceInfo {
  duid?: string;
  name?: string;
  model?: string;
  productName?: string;
  firmware?: string;
  localIp?: string;
  online?: boolean;
}

export interface RoborockVacuumStatus {
  stateCode: number;
  stateName: string;
  stateFi: string;
  battery: number;
  errorCode: number;
  errorName: string | null;
  errorFi: string | null;
  dockErrorCode: number;
  dockErrorFi: string | null;
  fanPower: number;
  waterBoxMode: number;
  mopMode: number;
  inCleaning: boolean;
  inReturning: boolean;
  isCharging: boolean;
  isPaused: boolean;
  isDocked: boolean;
  cleanAreaM2: number | null;
  cleanTimeMin: number | null;
  waterShortage: boolean;
}

export interface RoborockConsumables {
  mainBrushPct: number | null;
  mainBrushLeftHours: number | null;
  sideBrushPct: number | null;
  sideBrushLeftHours: number | null;
  filterPct: number | null;
  filterLeftHours: number | null;
  sensorDirtyPct: number | null;
  sensorDirtyLeftHours: number | null;
}

export interface RoborockRoom {
  id: number;
  name: string;
}

export interface RoborockAutomationConfig {
  enabled: boolean;
  days: number[];
  time: string;
  roomIds: number[];
  repeat: number;
  skipWhenSaunaOn: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  preferCheapSpot: boolean;
  maxSpotCents: number;
  alertOnError: boolean;
  lastRunDate: string | null;
  lastStatusText: string;
}

export interface RoborockState {
  bridgeOnline: boolean;
  localIp: string;
  authenticated: boolean;
  email: string | null;
  connected: boolean;
  device: RoborockDeviceInfo | null;
  status: RoborockVacuumStatus | null;
  consumables: RoborockConsumables | null;
  rooms: RoborockRoom[];
  lastUpdated: number | null;
  error: string | null;
  automation: RoborockAutomationConfig;
}

export function useRoborock() {
  const [data, setData] = useState<RoborockState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await apiFetch('/api/roborock');
      if (res.ok) {
        const json: RoborockState = await res.json();
        setData(json);
        setError(null);
      }
    } catch (err: any) {
      setError(err.message || 'Roborock-tilan haku epäonnistui');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 8000);
    return () => clearInterval(timer);
  }, [refresh]);

  const requestCode = useCallback(async (email: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/roborock/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Koodin lähetys epäonnistui');
      return { ok: true };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setBusy(false);
    }
  }, []);

  const verifyCode = useCallback(async (email: string, code: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/roborock/auth/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Kirjautuminen epäonnistui');
      if (json.roborock) setData(json.roborock);
      return { ok: true };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setBusy(false);
    }
  }, []);

  const logout = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/roborock/auth/logout', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Uloskirjautuminen epäonnistui');
      if (json.roborock) setData(json.roborock);
      return { ok: true };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setBusy(false);
    }
  }, []);

  const sendCommand = useCallback(async (command: string, params?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/roborock/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, params }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Komennon lähetys epäonnistui');
      if (json.roborock) setData(json.roborock);
      return { ok: true };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setBusy(false);
    }
  }, []);

  const updateAutomation = useCallback(async (patch: Partial<RoborockAutomationConfig>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/roborock/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Automaation tallennus epäonnistui');
      if (json.roborock) setData(json.roborock);
      return { ok: true };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setBusy(false);
    }
  }, []);

  return {
    data,
    loading,
    busy,
    error,
    refresh,
    requestCode,
    verifyCode,
    logout,
    sendCommand,
    updateAutomation,
  };
}
