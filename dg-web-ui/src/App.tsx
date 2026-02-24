import React, { useEffect, useMemo, useRef, useState } from "react";
import { Command } from '@tauri-apps/plugin-shell';


// ---- types ----
type ScanDevice = { address: string; rssi: number };
type Status = {
  connected: boolean;
  version: "v2" | "v3" | null;
  address: string | null;
  battery?: number | null;
  strengthA?: number | null;
  strengthB?: number | null;
};

const API_BASE = "http://127.0.0.1:3000";

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForBackend(timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${API_BASE}/api/status`);
      console.log(r)
      if (r.ok) return;
    } catch {
      // ignore
    }
    await sleep(200);
  }
  throw new Error("Backend did not start in time.");
}

async function apiScan(version: "v2" | "v3") {
  const r = await fetch(`${API_BASE}/api/scan?version=${version}`);
  if (!r.ok) throw new Error(await r.text());
  return (await r.json()) as ScanDevice[];
}

async function apiConnect(version: "v2" | "v3", address?: string) {
  const r = await fetch(`${API_BASE}/api/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version, address: address ?? null }),
  });
  if (!r.ok) throw new Error(await r.text());
  return (await r.json()) as Status;
}

async function apiDisconnect() {
  const r = await fetch(`${API_BASE}/api/disconnect`, { method: "POST" });
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

async function apiStatus() {
  const r = await fetch(`${API_BASE}/api/status`);
  if (!r.ok) throw new Error(await r.text());
  return (await r.json()) as Status;
}

export default function App() {
  const [backendReady, setBackendReady] = useState(false);
  const [backendError, setBackendError] = useState<string | null>(null);

  const [version, setVersion] = useState<"v2" | "v3">("v2");
  const [devices, setDevices] = useState<ScanDevice[]>([]);
  const [selected, setSelected] = useState<string | null>(null);

  const [status, setStatus] = useState<Status>({
    connected: false,
    version: null,
    address: null,
  });

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>("");


  // Keep the child process handle so we can optionally kill it (not required for MVP)
  const backendChildRef = useRef<any>(null);

  const selectedDevice = useMemo(
    () => devices.find((d) => d.address === selected) ?? null,
    [devices, selected]
  );

  // 1) Start backend sidecar on app load, then wait until it's reachable
  useEffect(() => {
    (async () => {
      try {
        setBackendError(null);
        setMsg("Starting backend...");

        // IMPORTANT: sidecar name must match your externalBin config entry
        // example: externalBin: ["bin/dglab_backend"]
        const cmd = Command.sidecar("bin/app");
        backendChildRef.current = await cmd.spawn();

        setMsg("Waiting for backend...");
        await waitForBackend(8000);

        setBackendReady(true);
        setMsg("Backend ready.");

        // initial status
        const s = await apiStatus();
        setStatus(s);
      } catch (e: any) {
        setBackendError(e?.message ?? String(e));
        setMsg("");
      }
    })();

    // Optional: cleanup on unmount (dev hot reload)
    return () => {
      // If you want to kill on close, you'll do this in Tauri Rust side usually.
      // For now, we leave it running.
    };
  }, []);

  // 2) Poll status while connected (simple MVP)
  useEffect(() => {
    if (!backendReady) return;
    const id = window.setInterval(async () => {
      try {
        const s = await apiStatus();
        setStatus(s);
      } catch {
        // ignore transient errors
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [backendReady]);

  async function onScan() {
    setBusy(true);
    try {
      setMsg("Scanning...");
      const list = await apiScan(version);
      // sort by RSSI (higher/less negative is closer)
      list.sort((a, b) => b.rssi - a.rssi);
      setDevices(list);
      setSelected(list[0]?.address ?? null);
      setMsg(list.length ? `Found ${list.length} device(s).` : "No devices found.");
    } catch (e: any) {
      setMsg("");
      alert(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onConnect() {
    if (!selected) return;
    setBusy(true);
    try {
      setMsg("Connecting...");
      const s = await apiConnect(version, selected);
      setStatus(s);
      setMsg("Connected.");
    } catch (e: any) {
      setMsg("");
      alert(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onDisconnect() {
    setBusy(true);
    try {
      setMsg("Disconnecting...");
      await apiDisconnect();
      const s = await apiStatus();
      setStatus(s);
      setMsg("Disconnected.");
    } catch (e: any) {
      setMsg("");
      alert(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ fontFamily: "system-ui", padding: 16, maxWidth: 900, margin: "0 auto" }}>
      <h2 style={{ marginTop: 0 }}>DGLAB Controller</h2>

      {!backendReady && (
        <div style={{ padding: 12, border: "1px solid #ddd", borderRadius: 12 }}>
          <div style={{ fontWeight: 600 }}>Backend</div>
          {backendError ? (
            <div style={{ marginTop: 8, color: "crimson" }}>{backendError}</div>
          ) : (
            <div style={{ marginTop: 8 }}>{msg || "Starting..."}</div>
          )}
        </div>
      )}

      {backendReady && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            {/* Left: Scan + device list */}
            <div style={{ padding: 12, border: "1px solid #ddd", borderRadius: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ fontWeight: 600 }}>Connect</div>
                <select
                  value={version}
                  onChange={(e) => setVersion(e.target.value as "v2" | "v3")}
                  disabled={busy}
                >
                  <option value="v2">v2</option>
                  <option value="v3">v3</option>
                </select>
              </div>

              <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
                <button onClick={onScan} disabled={busy}>
                  Scan
                </button>
                <button onClick={onConnect} disabled={busy || !selected || status.connected}>
                  Connect
                </button>
                <button onClick={onDisconnect} disabled={busy || !status.connected}>
                  Disconnect
                </button>
              </div>

              <div style={{ marginTop: 10, color: "#555" }}>{msg}</div>

              <div style={{ marginTop: 12 }}>
                {devices.length === 0 ? (
                  <div style={{ color: "#777" }}>No scan results yet.</div>
                ) : (
                  <div style={{ display: "grid", gap: 6 }}>
                    {devices.map((d) => {
                      const isSel = d.address === selected;
                      return (
                        <button
                          key={d.address}
                          onClick={() => setSelected(d.address)}
                          disabled={busy || status.connected} // lock selection while connected for simplicity
                          style={{
                            textAlign: "left",
                            padding: "10px 10px",
                            borderRadius: 10,
                            border: isSel ? "2px solid #333" : "1px solid #ddd",
                            background: isSel ? "#f3f3f3" : "white",
                            cursor: "pointer",
                          }}
                        >
                          <div style={{ fontWeight: 600 }}>{d.address}</div>
                          <div style={{ fontSize: 12, color: "#666" }}>RSSI: {d.rssi}</div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {selectedDevice && (
                <div style={{ marginTop: 10, fontSize: 12, color: "#666" }}>
                  Selected: {selectedDevice.address} (RSSI {selectedDevice.rssi})
                </div>
              )}
            </div>

            {/* Right: status */}
            <div style={{ padding: 12, border: "1px solid #ddd", borderRadius: 12 }}>
              <div style={{ fontWeight: 600 }}>Status</div>

              <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
                <Row label="Connected" value={status.connected ? "Yes" : "No"} />
                <Row label="Version" value={status.version ?? "-"} />
                <Row label="Address" value={status.address ?? "-"} />
                <Row label="Battery" value={status.battery ?? "-"} />
                <Row label="Strength A" value={status.strengthA ?? "-"} />
                <Row label="Strength B" value={status.strengthB ?? "-"} />
              </div>

              <div style={{ marginTop: 12, fontSize: 12, color: "#666" }}>
                (This MVP polls <code>/api/status</code> every 500ms.)
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: any }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
      <div style={{ color: "#555" }}>{label}</div>
      <div style={{ fontWeight: 600, maxWidth: 420, overflow: "hidden", textOverflow: "ellipsis" }}>
        {String(value)}
      </div>
    </div>
  );
}