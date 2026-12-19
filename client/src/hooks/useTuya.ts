import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../lib/api';
import { stableSortTuyaDevices } from '../lib/sensorUtils';
import type { TuyaDevice, SaunaState, TuyaStatusResponse } from '../types/tuya';

export function useTuya() {
  const [devices, setDevices] = useState<TuyaDevice[]>([]);
  const [sauna, setSauna] = useState<SaunaState | null>(null);
  const [configured, setConfigured] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await apiFetch('/api/tuya/devices');
      if (res.ok) {
        const data: TuyaStatusResponse = await res.json();
        setDevices(stableSortTuyaDevices(data.devices || []));
        setSauna(data.sauna || null);
        setConfigured(data.configured ?? true);
        setError(null);
      }
    } catch (err: any) {
      setError(err.message || 'Virhe SmartLife-laitteiden haussa');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();

    // Light 30s fallback HTTP sync (live updates arrive instantly via WebSocket)
    const interval = setInterval(fetchStatus, 30000);

    // Real-time WebSocket event listener
    const handleWsEvent = (event: Event) => {
      try {
        const msg = (event as CustomEvent)?.detail;
        if (!msg) return;
        if (msg.type === 'snapshot' && msg.tuya) {
          if (msg.tuya.devices) setDevices(stableSortTuyaDevices(msg.tuya.devices));
          if (msg.tuya.sauna) setSauna(msg.tuya.sauna);
          setLoading(false);
        } else if (msg.type === 'tuya_devices') {
          if (msg.devices) setDevices(stableSortTuyaDevices(msg.devices));
          if (msg.sauna) setSauna(msg.sauna);
          setLoading(false);
        } else if (msg.type === 'sauna_status') {
          if (msg.sauna) setSauna(msg.sauna);
        }
      } catch {
        // ignore
      }
    };

    window.addEventListener('kotialy:ws', handleWsEvent);

    return () => {
      clearInterval(interval);
      window.removeEventListener('kotialy:ws', handleWsEvent);
    };
  }, [fetchStatus]);

  const setSaunaPower = async (state: boolean, durationMinutes = 105) => {
    setActionLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/tuya/sauna', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state, duration_minutes: durationMinutes }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Saunan kytkentä epäonnistui');
      }

      const data = await res.json();
      if (data.sauna) setSauna(data.sauna);
      return data.sauna;
    } catch (err: any) {
      setError(err.message || 'Saunan kytkentävirhe');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const scheduleSauna = async (delayMinutes: number, durationMinutes = 105) => {
    setActionLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/tuya/sauna/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delay_minutes: delayMinutes, duration_minutes: durationMinutes }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Saunan ajastus epäonnistui');
      }

      const data = await res.json();
      if (data.sauna) setSauna(data.sauna);
      return data.sauna;
    } catch (err: any) {
      setError(err.message || 'Saunan ajastusvirhe');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const cancelScheduledSauna = async () => {
    setActionLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/tuya/sauna/cancel-schedule', {
        method: 'POST',
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Ajastuksen peruutus epäonnistui');
      }

      const data = await res.json();
      if (data.sauna) setSauna(data.sauna);
      return data.sauna;
    } catch (err: any) {
      setError(err.message || 'Ajastuksen peruutusvirhe');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const refreshDevices = async () => {
    setRefreshing(true);
    try {
      const res = await apiFetch('/api/tuya/refresh', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        if (data.devices) setDevices(stableSortTuyaDevices(data.devices));
        if (data.sauna) setSauna(data.sauna);
      }
    } catch (err: any) {
      setError(err.message || 'Päivitys epäonnistui');
    } finally {
      setRefreshing(false);
    }
  };

  return {
    devices,
    sauna,
    configured,
    loading,
    refreshing,
    actionLoading,
    error,
    setSaunaPower,
    scheduleSauna,
    cancelScheduledSauna,
    refreshDevices,
    refetch: fetchStatus,
  };
}
