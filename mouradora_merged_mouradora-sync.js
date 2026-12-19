// Mouradora TV Integrated Sync Engine (401-safe, multi-device)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export function detectMediaType(url) {
  if (!url) return "video";
  if (/youtu\.be\/|youtube\.com\/(watch|embed|shorts)/i.test(url)) return "youtube";
  if (/\.m3u8(\?|$)/i.test(url)) return "hls";
  return "video";
}

export function extractYouTubeId(url) {
  const m = String(url || "").match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

export function computePositionSec(state) {
  const base = Number(state?.position_sec ?? state?.positionSec ?? 0) || 0;
  const isPlaying = Boolean(state?.is_playing ?? state?.isPlaying);
  const startedAt = state?.started_at || state?.startedAt;
  if (!isPlaying || !startedAt) return Math.max(0, base);
  const elapsed = (Date.now() - new Date(startedAt).getTime()) / 1000;
  return Math.max(0, base + elapsed);
}

export function encodeStateToHash(state) {
  const json = JSON.stringify(state);
  const b64 = btoa(unescape(encodeURIComponent(json)));
  const url = new URL(window.location.href);
  url.hash = "sync=" + encodeURIComponent(b64);
  try { history.replaceState(null, "", url.toString()); } catch {}
  return url.toString();
}

export function decodeStateFromHash() {
  const m = window.location.hash.match(/sync=([^&]+)/);
  if (!m) return null;
  try {
    const b64 = decodeURIComponent(m[1]);
    return JSON.parse(decodeURIComponent(escape(atob(b64))));
  } catch {
    return null;
  }
}

function isAuthError(err) {
  const msg = String(err?.message || "").toLowerCase();
  const code = String(err?.code || "").toLowerCase();
  const status = Number(err?.status || err?.statusCode || 0);
  return (
    status === 401 ||
    status === 403 ||
    msg.includes("401") ||
    msg.includes("jwt") ||
    msg.includes("invalid api key") ||
    msg.includes("unauthorized") ||
    code === "pgrst301"
  );
}

export function createMouradoraSync({
  supabaseUrl = "",
  supabaseAnonKey = "",
  channelId = "main",
  onState,
  onStatus,
}) {
  let supabase = null;
  let supabaseDisabled = false;
  let pollTimer = null;
  let channel = null;

  const bc = "BroadcastChannel" in window ? new BroadcastChannel("mouradora_tv_" + channelId) : null;
  if (bc) {
    bc.onmessage = (ev) => {
      if (ev?.data) onState?.(ev.data, "broadcast");
    };
  }

  const onHashChange = () => {
    const s = decodeStateFromHash();
    if (s) onState?.(s, "hash");
  };
  window.addEventListener("hashchange", onHashChange);

  const cleanUrl = String(supabaseUrl || "").trim().replace(/\/+$/, "");
  const cleanKey = String(supabaseAnonKey || "").trim();

  const switchToFallback = (reason) => {
    supabaseDisabled = true;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    onStatus?.({ mode: "fallback", reason });
  };

  if (cleanUrl && cleanKey && cleanUrl.startsWith("https://")) {
    try {
      supabase = createClient(cleanUrl, cleanKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      onStatus?.({ mode: "supabase_connecting" });
    } catch (e) {
      switchToFallback(e?.message || "Invalid Supabase config");
    }
  } else {
    switchToFallback("No Supabase keys provided");
  }

  async function pullSupabase() {
    if (!supabase || supabaseDisabled) return null;
    try {
      const { data, error } = await supabase
        .from("live_playback_state")
        .select("*")
        .eq("channel_id", channelId)
        .maybeSingle();

      if (error) {
        if (isAuthError(error)) {
          switchToFallback("Supabase 401/Auth -> Fallback");
        } else {
          onStatus?.({ mode: "error", reason: error.message });
        }
        return null;
      }
      onStatus?.({ mode: "supabase_live" });
      return data;
    } catch (e) {
      switchToFallback(e?.message || "Network error");
      return null;
    }
  }

  async function pushState(nextState) {
    const normalized = {
      channel_id: channelId,
      media_type: nextState.media_type || detectMediaType(nextState.media_url),
      media_url: nextState.media_url || "",
      title: nextState.title || "",
      ticker: nextState.ticker || "",
      is_playing: Boolean(nextState.is_playing),
      position_sec: Number(nextState.position_sec || 0),
      started_at: nextState.started_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const shareUrl = encodeStateToHash(normalized);
    try { localStorage.setItem("mouradora_last_state_" + channelId, JSON.stringify(normalized)); } catch {}
    bc?.postMessage(normalized);
    onState?.(normalized, "local");

    if (supabase && !supabaseDisabled) {
      try {
        const { error } = await supabase
          .from("live_playback_state")
          .upsert(normalized, { onConflict: "channel_id" });

        if (error) {
          if (isAuthError(error)) {
            switchToFallback("Supabase 401 on write -> Fallback");
          } else {
            onStatus?.({ mode: "error", reason: error.message });
          }
        } else {
          onStatus?.({ mode: "supabase_live" });
        }
      } catch (e) {
        switchToFallback(e?.message || "Write failed");
      }
    }

    return shareUrl;
  }

  async function sendChat(senderName, message) {
    const payload = {
      id: crypto?.randomUUID ? crypto.randomUUID() : String(Date.now()),
      sender_name: senderName || "ضيف",
      message,
      created_at: new Date().toISOString(),
    };
    bc?.postMessage({ __type: "chat", payload });
    if (supabase && !supabaseDisabled) {
      const { error } = await supabase.from("chat_messages").insert(payload);
      if (error && isAuthError(error)) switchToFallback("Supabase 401 on chat");
    }
    return payload;
  }

  async function start() {
    const fromHash = decodeStateFromHash();
    if (fromHash) onState?.(fromHash, "hash");
    else {
      try {
        const cached = JSON.parse(localStorage.getItem("mouradora_last_state_" + channelId) || "null");
        if (cached) onState?.(cached, "cache");
      } catch {}
    }

    const initial = await pullSupabase();
    if (initial) onState?.(initial, "supabase");

    if (supabase && !supabaseDisabled) {
      channel = supabase
        .channel("live_sync_" + channelId)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "live_playback_state", filter: `channel_id=eq.${channelId}` },
          (payload) => {
            if (payload?.new) onState?.(payload.new, "realtime");
          }
        )
        .subscribe((status) => {
          if (status === "SUBSCRIBED") onStatus?.({ mode: "supabase_live" });
        });

      pollTimer = setInterval(async () => {
        const latest = await pullSupabase();
        if (latest) onState?.(latest, "poll");
      }, 5000);
    }
  }

  function destroy() {
    if (pollTimer) clearInterval(pollTimer);
    if (channel && supabase) supabase.removeChannel(channel);
    bc?.close();
    window.removeEventListener("hashchange", onHashChange);
  }

  return { start, pushState, pullSupabase, sendChat, destroy };
}
