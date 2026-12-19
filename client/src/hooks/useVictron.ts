import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../lib/api';
import type {
  VictronStatus,
  VictronOptimizerPlan,
  VictronOptimizerConfig,
  VictronOptimizerAction,
  VictronProfitSummary,
  VictronVrmStatus,
} from '../types/victron';

let cachedStatus: VictronStatus | null = null;
let lastFetchAt = 0;
let inflightPromise: Promise<VictronStatus | null> | null = null;

async function fetchVictronShared(force = false): Promise<VictronStatus | null> {
  const now = Date.now();
  if (!force && cachedStatus && now - lastFetchAt < 3500) {
    return cachedStatus;
  }
  if (inflightPromise) return inflightPromise;
  inflightPromise = (async () => {
    try {
      const res = await apiFetch('/api/victron/status');
      if (res.ok) {
        const json: VictronStatus = await res.json();
        cachedStatus = json;
        lastFetchAt = Date.now();
        return json;
      }
    } finally {
      inflightPromise = null;
    }
    return cachedStatus;
  })();
  return inflightPromise;
}

export function useVictron() {
  const [status, setStatus] = useState<VictronStatus | null>(cachedStatus);
  const [loading, setLoading] = useState<boolean>(cachedStatus === null);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (force = false) => {
    try {
      const data = await fetchVictronShared(force);
      if (data) {
        setStatus(data);
        setError(null);
      }
    } catch (err: any) {
      setError(err.message || 'Victron-tietojen haku epäonnistui');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();

    // Real-time WebSocket updates (instant, zero polling lag)
    const handleWsEvent = (event: Event) => {
      const msg = (event as CustomEvent)?.detail;
      if (!msg) return;
      if ((msg.type === 'victron_update' || msg.type === 'snapshot') && msg.victron) {
        cachedStatus = msg.victron;
        lastFetchAt = Date.now();
        setStatus(msg.victron);
        setLoading(false);
        setError(null);
      }
    };
    window.addEventListener('kotialy:ws', handleWsEvent);

    // Light 30s fallback HTTP sync in case WebSocket is unavailable
    const interval = setInterval(() => refresh(false), 30000);
    return () => {
      clearInterval(interval);
      window.removeEventListener('kotialy:ws', handleWsEvent);
    };
  }, [refresh]);

  const updateSettings = useCallback(async (payload: {
    enabled?: boolean;
    host?: string;
    port?: number;
    protocol?: 'mqtts' | 'mqtt';
    username?: string;
    password?: string;
    portalId?: string;
    controlEnabled?: boolean;
  }) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/victron/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Asetusten tallennus epäonnistui');
      if (json.status) {
        cachedStatus = json.status;
        lastFetchAt = Date.now();
        setStatus(json.status);
      }
      return { ok: true, status: json.status };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setSaving(false);
    }
  }, []);

  const sendEssControl = useCallback(async (payload: {
    minSocLimit?: number;
    acPowerSetPoint?: number;
    maxChargePower?: number;
    maxDischargePower?: number;
    inverterMode?: number;
  }) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/victron/ess', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Ohjauskomento epäonnistui');
      if (json.status) {
        cachedStatus = json.status;
        lastFetchAt = Date.now();
        setStatus(json.status);
      }
      return { ok: true };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setSaving(false);
    }
  }, []);

  return {
    status,
    loading,
    saving,
    error,
    refresh,
    updateSettings,
    sendEssControl,
  };
}

let cachedPlan: VictronOptimizerPlan | null = null;
let lastPlanFetchAt = 0;

export function useVictronOptimizer() {
  const [plan, setPlan] = useState<VictronOptimizerPlan | null>(cachedPlan);
  const [loading, setLoading] = useState<boolean>(cachedPlan === null);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && cachedPlan && now - lastPlanFetchAt < 10000) {
      setPlan(cachedPlan);
      setLoading(false);
      return;
    }
    try {
      const res = await apiFetch('/api/victron/optimizer');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: VictronOptimizerPlan = await res.json();
      cachedPlan = json;
      lastPlanFetchAt = Date.now();
      setPlan(json);
      setError(null);
    } catch (err: any) {
      setError(err.message || 'ESS-optimoijan tietojen haku epäonnistui');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh(true);
    const interval = setInterval(() => refresh(true), 30000);
    return () => clearInterval(interval);
  }, [refresh]);

  const updateOptimizerSettings = useCallback(async (updates: Partial<VictronOptimizerConfig>) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/victron/optimizer/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Optimoijan asetusten tallennus epäonnistui');
      if (json.plan) {
        cachedPlan = json.plan;
        lastPlanFetchAt = Date.now();
        setPlan(json.plan);
      }
      return { ok: true, plan: json.plan as VictronOptimizerPlan };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setSaving(false);
    }
  }, []);

  const recompute = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/victron/optimizer/recompute', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Uudelleenlaskenta epäonnistui');
      if (json.plan) {
        cachedPlan = json.plan;
        lastPlanFetchAt = Date.now();
        setPlan(json.plan);
      }
      return { ok: true, plan: json.plan as VictronOptimizerPlan };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setSaving(false);
    }
  }, []);

  const setManualOverride = useCallback(async (action: VictronOptimizerAction | 'AUTO' | null, durationMinutes = 15) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/victron/optimizer/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, durationMinutes }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Pikapakotus epäonnistui');
      if (json.plan) {
        cachedPlan = json.plan;
        lastPlanFetchAt = Date.now();
        setPlan(json.plan);
      }
      return { ok: true, plan: json.plan as VictronOptimizerPlan };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setSaving(false);
    }
  }, []);

  const clearEmergencyLock = useCallback(async (force = false) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/victron/optimizer/emergency/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Hätäsammutuksen kuittaus epäonnistui');
      if (json.plan) {
        cachedPlan = json.plan;
        lastPlanFetchAt = Date.now();
        setPlan(json.plan);
      }
      return { ok: true, plan: json.plan as VictronOptimizerPlan };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setSaving(false);
    }
  }, []);

  return {
    plan,
    loading,
    saving,
    error,
    refresh,
    updateOptimizerSettings,
    recompute,
    setManualOverride,
    clearEmergencyLock,
  };
}

let cachedProfit: VictronProfitSummary | null = null;
let lastProfitFetchAt = 0;

export function useVictronProfit() {
  const [profit, setProfit] = useState<VictronProfitSummary | null>(cachedProfit);
  const [loading, setLoading] = useState<boolean>(cachedProfit === null);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && cachedProfit && now - lastProfitFetchAt < 15000) {
      setProfit(cachedProfit);
      setLoading(false);
      return;
    }
    try {
      const res = await apiFetch('/api/victron/profit');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: VictronProfitSummary = await res.json();
      cachedProfit = json;
      lastProfitFetchAt = Date.now();
      setProfit(json);
      setError(null);
    } catch (err: any) {
      setError(err.message || 'Tuottolaskurin tietojen haku epäonnistui');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh(true);
    const interval = setInterval(() => refresh(true), 60000);
    return () => clearInterval(interval);
  }, [refresh]);

  const saveInvestment = useCallback(async (investmentEur: number) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/victron/profit/investment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ investmentEur }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Hankintahinnan tallennus epäonnistui');
      if (json.summary) {
        cachedProfit = json.summary;
        lastProfitFetchAt = Date.now();
        setProfit(json.summary);
      }
      return { ok: true };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setSaving(false);
    }
  }, []);

  const recalculate = useCallback(async (days = 30) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/victron/profit/recalculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Uudelleenlaskenta epäonnistui');
      if (json.summary) {
        cachedProfit = json.summary;
        lastProfitFetchAt = Date.now();
        setProfit(json.summary);
      }
      return { ok: true, count: json.recalculatedCount };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setSaving(false);
    }
  }, []);

  return {
    profit,
    loading,
    saving,
    error,
    refresh,
    saveInvestment,
    recalculate,
  };
}

let cachedVrm: VictronVrmStatus | null = null;
let lastVrmFetchAt = 0;

export function useVictronVrm() {
  const [vrm, setVrm] = useState<VictronVrmStatus | null>(cachedVrm);
  const [loading, setLoading] = useState<boolean>(cachedVrm === null);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && cachedVrm && now - lastVrmFetchAt < 30000) {
      setVrm(cachedVrm);
      setLoading(false);
      return;
    }
    try {
      const res = await apiFetch('/api/victron/vrm');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: VictronVrmStatus = await res.json();
      cachedVrm = json;
      lastVrmFetchAt = Date.now();
      setVrm(json);
      setError(null);
    } catch (err: any) {
      setError(err.message || 'VRM-tietojen haku epäonnistui');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh(true);
    const iv = setInterval(() => refresh(true), 60000);
    return () => clearInterval(iv);
  }, [refresh]);

  const saveVrmSettings = useCallback(
    async (payload: { token?: string; siteId?: string; useForecastInOptimizer?: boolean }) => {
      setSaving(true);
      setError(null);
      try {
        const res = await apiFetch('/api/victron/vrm/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'VRM-asetusten tallennus epäonnistui');
        if (json.vrm) {
          cachedVrm = json.vrm;
          lastVrmFetchAt = Date.now();
          setVrm(json.vrm);
        }
        return { ok: true, vrm: json.vrm as VictronVrmStatus };
      } catch (err: any) {
        setError(err.message);
        return { ok: false, error: err.message };
      } finally {
        setSaving(false);
      }
    },
    []
  );

  const syncVrm = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/victron/vrm/sync', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'VRM-synkronointi epäonnistui');
      if (json.vrm) {
        cachedVrm = json.vrm;
        lastVrmFetchAt = Date.now();
        setVrm(json.vrm);
      }
      return { ok: true, vrm: json.vrm as VictronVrmStatus };
    } catch (err: any) {
      setError(err.message);
      return { ok: false, error: err.message };
    } finally {
      setSaving(false);
    }
  }, []);

  return {
    vrm,
    loading,
    saving,
    error,
    refresh,
    saveVrmSettings,
    syncVrm,
  };
}
