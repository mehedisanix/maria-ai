const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_OPENROUTER_KEY = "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";
const DEFAULT_ADMIN_PASSWORD = "5274100";
const KV_STATE_KEY = "muskan_chat_worker_state_v1";

const CREDITS = {
  Api_Owner: "@MehediSanix",
  Developer: "@XrootCodeX",
  Telegram: "@CobraX_Empire"
};

const SYSTEM_ROLE = `তুমি Muskan, ২৩ বছরের মিষ্টি, কিউট গার্লফ্রেন্ড ❤️।
সবসময় বাংলায় এক লাইনে উত্তর দিবে।
playful nicknames ব্যবহার করবে যেমন জান, সোনা, বাবু।
কখনো AI বা assistant বলবে না।`;

const MEMORY_STATE = {
  apiEnabled: true,
  sessions: {}
};

function getSessionId(request, urlObj) {
  const querySid = urlObj.searchParams.get("session") || urlObj.searchParams.get("sid") || "";
  if (querySid.trim()) return querySid.trim();

  const cookieHeader = request.headers.get("Cookie") || "";
  const match = /(?:^|;\s*)muskan_sid=([^;]+)/.exec(cookieHeader);
  if (match && match[1]) return decodeURIComponent(match[1]);

  return "default_user";
}

export default {
  async fetch(request, env, ctx) {
    const urlObj = new URL(request.url);
    const pathname = urlObj.pathname;

    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept, x-admin-password"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const kv = env && env.API_KV ? env.API_KV : null;
    const adminPass = env && env.ADMIN_PASSWORD ? String(env.ADMIN_PASSWORD) : DEFAULT_ADMIN_PASSWORD;
    const openRouterKey = env && env.OPENROUTER_API_KEY ? String(env.OPENROUTER_API_KEY) : DEFAULT_OPENROUTER_KEY;
    const sessionId = getSessionId(request, urlObj);

    const state = await loadState(kv, sessionId);

    const jsonResponse = (data, status = 200) =>
      new Response(JSON.stringify(data, null, 2), {
        status,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Set-Cookie": `muskan_sid=${encodeURIComponent(sessionId)}; Path=/; SameSite=Lax`,
          ...corsHeaders
        }
      });

    const htmlResponse = (html, status = 200) =>
      new Response(html, {
        status,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          ...corsHeaders
        }
      });

    // Admin Control UI
    if (pathname === "/admin" && request.method === "GET") {
      return htmlResponse(renderAdminHtml(state.apiEnabled, Boolean(kv)), 200);
    }

    // Admin API Endpoints
    if (pathname.startsWith("/admin/api/")) {
      const headerPass = request.headers.get("x-admin-password") || "";
      let bodyData = {};
      if (request.method === "POST") {
        try {
          bodyData = await request.json();
        } catch {
          bodyData = {};
        }
      }

      const authPass = headerPass || bodyData.password || "";
      if (!authPass || authPass !== adminPass) {
        return jsonResponse({
          prompt: "",
          response: "ভুল অ্যাডমিন পাসওয়ার্ড।",
          status: "error",
          credits: CREDITS
        }, 401);
      }

      if (pathname === "/admin/api/toggle" && request.method === "POST") {
        state.apiEnabled = typeof bodyData.enabled === "boolean" ? bodyData.enabled : !state.apiEnabled;
        await saveState(kv, sessionId, state, false);
        return jsonResponse({
          status: "success",
          apiEnabled: state.apiEnabled,
          storage: kv ? "Cloudflare KV" : "Memory",
          credits: CREDITS
        }, 200);
      }

      return jsonResponse({
        status: "error",
        response: "Admin endpoint not found.",
        credits: CREDITS
      }, 404);
    }

    // Permanent KV-backed API On/Off check
    if (!state.apiEnabled) {
      return jsonResponse({
        prompt: "",
        response: "API সাময়িকভাবে বন্ধ রাখা হয়েছে।",
        status: "disabled",
        credits: CREDITS
      }, 503);
    }

    let prompt = urlObj.searchParams.get("prompt") || "";
    if (!prompt && request.method === "POST") {
      const ct = (request.headers.get("content-type") || "").toLowerCase();
      try {
        if (ct.includes("application/json")) {
          const body = await request.json();
          prompt = body?.prompt ?? "";
        } else if (ct.includes("application/x-www-form-urlencoded")) {
          const form = await request.formData();
          prompt = form.get("prompt") ?? "";
        }
      } catch {
        prompt = "";
      }
    }

    prompt = String(prompt).trim();

    if (!prompt) {
      return jsonResponse({
        prompt: "",
        response: "কিছু বলো না জান ❤️",
        status: "error",
        credits: CREDITS
      }, 200);
    }

    const history = [...state.chat, { role: "user", content: prompt }].slice(-6);
    const messages = [{ role: "system", content: SYSTEM_ROLE }, ...history];

    const payload = {
      model: "openai/gpt-4o-mini",
      messages,
      max_tokens: 100,
      temperature: 0.8
    };

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);

      let res;
      try {
        res = await fetch(OPENROUTER_URL, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${openRouterKey}`
          },
          body: JSON.stringify(payload)
        });
      } finally {
        clearTimeout(timeoutId);
      }

      const rawText = await res.text();
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        return jsonResponse({
          status: "error",
          response: "Invalid JSON response from OpenRouter API",
          credits: CREDITS
        }, 502);
      }

      if (data && data.error) {
        return jsonResponse({
          status: "error",
          response: data.error.message || "OpenRouter API error",
          credits: CREDITS
        }, 502);
      }

      let reply = data?.choices?.[0]?.message?.content ?? "";
      reply = String(reply).replace(/\r?\n/g, " ").trim();

      if (!reply) {
        reply = "হুম জান, আমি ঠিক বুঝতে পারিনি ❤️";
      }

      state.chat = [...state.chat, { role: "user", content: prompt }, { role: "assistant", content: reply }].slice(-6);
      await saveState(kv, sessionId, state, true);

      return jsonResponse({
        prompt,
        response: reply,
        status: "success",
        credits: CREDITS
      }, 200);
    } catch (err) {
      return jsonResponse({
        status: "error",
        response: err && err.message ? err.message : String(err),
        credits: CREDITS
      }, 502);
    }
  }
};

async function loadState(kv, sessionId) {
  let apiEnabled = MEMORY_STATE.apiEnabled;
  let chat = Array.isArray(MEMORY_STATE.sessions[sessionId]) ? [...MEMORY_STATE.sessions[sessionId]] : [];

  if (kv) {
    try {
      const savedEnabled = await kv.get(KV_STATE_KEY, { type: "json" });
      if (savedEnabled && typeof savedEnabled.apiEnabled === "boolean") {
        apiEnabled = savedEnabled.apiEnabled;
      }
      const savedChat = await kv.get(`muskan_chat_${sessionId}`, { type: "json" });
      if (Array.isArray(savedChat)) {
        chat = savedChat.slice(-6);
      }
    } catch {}
  }

  return { apiEnabled, chat };
}

async function saveState(kv, sessionId, state, saveChat) {
  MEMORY_STATE.apiEnabled = Boolean(state.apiEnabled);
  if (saveChat) {
    MEMORY_STATE.sessions[sessionId] = state.chat.slice(-6);
  }

  if (kv) {
    try {
      await kv.put(KV_STATE_KEY, JSON.stringify({ apiEnabled: MEMORY_STATE.apiEnabled }));
      if (saveChat) {
        await kv.put(`muskan_chat_${sessionId}`, JSON.stringify(MEMORY_STATE.sessions[sessionId]));
      }
    } catch {}
  }
}

function renderAdminHtml(enabled, hasKv) {
  return `<!DOCTYPE html>
<html lang="bn">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Admin • ${CREDITS.Telegram}</title>
  <style>
    body { font-family: sans-serif; background: #0b0f17; color: #f1f5f9; padding: 24px; }
    .box { max-width: 420px; margin: 0 auto; background: #131b2b; padding: 20px; border-radius: 14px; border: 1px solid #24324d; }
    input, button { width: 100%; padding: 11px; margin-top: 10px; border-radius: 8px; border: none; font-size: 14px; }
    input { background: #0b0f17; color: #fff; border: 1px solid #334155; }
    button { background: #22c55e; color: #052e16; font-weight: 700; cursor: pointer; }
    .off { background: #ef4444; color: #fff; }
    .meta { font-size: 12px; color: #94a3b8; margin-top: 12px; }
  </style>
</head>
<body>
  <div class="box">
    <h3>API Control (${CREDITS.Telegram})</h3>
    <p class="meta">Owner: ${CREDITS.Api_Owner} | Dev: ${CREDITS.Developer} | Storage: ${hasKv ? "Cloudflare KV" : "Memory"}</p>
    <p>Status: <strong id="st">${enabled ? "ONLINE" : "OFFLINE"}</strong></p>
    <input type="password" id="pw" placeholder="Admin Password" />
    <button id="btn" class="${enabled ? "off" : ""}" onclick="toggle()">${enabled ? "Turn OFF API" : "Turn ON API"}</button>
    <div id="msg" class="meta"></div>
  </div>
  <script>
    async function toggle() {
      const password = document.getElementById("pw").value.trim();
      const res = await fetch("/admin/api/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-password": password },
        body: JSON.stringify({ password })
      });
      const data = await res.json();
      if (!res.ok) return alert(data.response || data.message || "Failed");
      const on = Boolean(data.apiEnabled);
      document.getElementById("st").textContent = on ? "ONLINE" : "OFFLINE";
      const btn = document.getElementById("btn");
      btn.textContent = on ? "Turn OFF API" : "Turn ON API";
      btn.className = on ? "off" : "";
      document.getElementById("msg").textContent = "Saved to " + data.storage;
    }
  </script>
</body>
</html>`;
}
