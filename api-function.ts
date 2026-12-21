// 24 SYSTEM: API мини-приложения и ответы бота. Токен бота берётся из секрета BOT_TOKEN.
import { createClient } from "npm:@supabase/supabase-js@2";

const APP_URL = "https://rogas24.github.io/24-system/";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
function adminKey() {
  try {
    const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    if (k && typeof k.default === "string") return k.default;
  } catch (_e) { /* fall through */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
}
const sb = createClient(SB_URL, adminKey(), { auth: { persistSession: false } });
const enc = new TextEncoder();
const COLLS = new Set(["channels", "days", "settings", "avatars"]);
const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const MAX_DOC = 120000;
const MAX_DOCS = 4000;
const MAX_AGE = 7 * 24 * 3600;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}
function hex(b: Uint8Array) {
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function hmac(key: Uint8Array, msg: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}
async function hookSecret(token: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(token + ":24system-hook"))));
}
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function tgCall(token: string, method: string, payload: unknown) {
  const r = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => ({}));
  return !!j.ok;
}
async function verify(token: string, initData: unknown): Promise<number | null> {
  if (typeof initData !== "string" || !initData || initData.length > 8000) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const check = [...p.entries()].map(([k, v]) => k + "=" + v).sort().join("\n");
  const sig = hex(await hmac(await hmac(enc.encode("WebAppData"), token), check));
  if (!same(sig, hash)) return null;
  const authDate = Number(p.get("auth_date"));
  if (!authDate || Date.now() / 1000 - authDate > MAX_AGE) return null;
  try {
    const id = Number(JSON.parse(p.get("user") || "{}").id);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}
const PAGE_HOSTS = ["youtube.com", "tiktok.com", "instagram.com"];
const IMG_HOSTS = ["ggpht.com", "googleusercontent.com", "ytimg.com", "tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com", "tiktokv.com", "cdninstagram.com", "fbcdn.net"];
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
function hostOk(h: string, list: string[]) {
  h = h.toLowerCase();
  return list.some((d) => h === d || h.endsWith("." + d));
}
async function readLimited(r: Response, max: number) {
  const reader = r.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let n = 0;
  while (n < max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    n += value.length;
  }
  try { await reader.cancel(); } catch (_e) { /* ignore */ }
  const out = new Uint8Array(Math.min(n, max));
  let o = 0;
  for (const c of chunks) {
    const part = c.subarray(0, Math.min(c.length, out.length - o));
    out.set(part, o);
    o += part.length;
    if (o >= out.length) break;
  }
  return out;
}
// Аватарка канала: открываем страницу канала, берём картинку из og:image.
async function channelAvatar(raw: string): Promise<{ bytes: Uint8Array; type: string } | { error: string }> {
  let u: URL;
  try { u = new URL(raw); } catch { return { error: "bad_url" }; }
  if (u.protocol !== "https:" || !hostOk(u.hostname, PAGE_HOSTS)) return { error: "unsupported_site" };
  const page = await fetch(u.toString(), {
    headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", "Accept": "text/html", "Cookie": "CONSENT=YES+1; SOCS=CAI" },
    redirect: "follow",
  });
  if (!page.ok || !hostOk(new URL(page.url).hostname, PAGE_HOSTS)) return { error: "page_blocked" };
  const html = new TextDecoder().decode(await readLimited(page, 1500000));
  const m = html.match(/<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  if (!m) return { error: "no_image" };
  let img: URL;
  try { img = new URL(m[1].replace(/&amp;/g, "&")); } catch { return { error: "no_image" }; }
  if (img.protocol !== "https:" || !hostOk(img.hostname, IMG_HOSTS)) return { error: "no_image" };
  const r = await fetch(img.toString(), { headers: { "User-Agent": UA }, redirect: "follow" });
  const type = (r.headers.get("content-type") || "").split(";")[0].trim();
  if (!r.ok || !hostOk(new URL(r.url).hostname, IMG_HOSTS) || !/^image\/(jpeg|png|webp)$/.test(type)) return { error: "no_image" };
  const bytes = await readLimited(r, 3000000);
  if (bytes.length < 200) return { error: "no_image" };
  return { bytes, type };
}
function toB64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
function isObj(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}
function deep(a: Record<string, unknown>, b: Record<string, unknown>) {
  for (const k of Object.keys(b)) {
    const v = b[k];
    if (isObj(v)) a[k] = deep(isObj(a[k]) ? (a[k] as Record<string, unknown>) : {}, v);
    else a[k] = v;
  }
  return a;
}

// ---------- Напоминания: вызывается по расписанию, шлёт тем, у кого к выбранному времени отмечено не всё ----------
function pad2(n: number) {
  return n < 10 ? "0" + n : "" + n;
}
function ymd(d: Date) {
  return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
}
function localNow(tz: string, off: unknown): { date: string; min: number } | null {
  try {
    if (tz) {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      }).formatToParts(new Date());
      const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
      const date = g("year") + "-" + g("month") + "-" + g("day");
      const min = Number(g("hour")) * 60 + Number(g("minute"));
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(min)) return { date, min };
    }
  } catch (_e) { /* неизвестная зона: пробуем по смещению */ }
  const o = Number(off);
  if (!Number.isFinite(o) || Math.abs(o) > 900) return null;
  const d = new Date(Date.now() + o * 60000);
  return { date: ymd(d), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
function usd(n: number) {
  return (Math.round(n * 100) / 100).toLocaleString("ru-RU") + " $";
}
async function runReminders(token: string) {
  const base = () => sb.from("docs").select("user_id,data").eq("coll", "settings").eq("id", "main");
  const q1 = await base().eq("data->remind->>on", "true").limit(2000);
  const q2 = await base().eq("data->remind->>week", "true").limit(2000);
  if (q1.error) throw q1.error;
  if (q2.error) throw q2.error;
  const users = new Map<number, Record<string, unknown>>();
  for (const row of [...(q1.data ?? []), ...(q2.data ?? [])]) {
    if (isObj(row.data) && isObj(row.data.remind)) users.set(Number(row.user_id), row.data.remind);
  }
  let sent = 0;
  for (const [uid, r] of users) {
    try {
      const m = /^(\d{2}):(\d{2})$/.exec(String(r.time || ""));
      const now = localNow(String(r.tz || ""), r.off);
      if (!m || !now) continue;
      const target = Number(m[1]) * 60 + Number(m[2]);
      if (now.min < target || now.min >= target + 30) continue;

      const [Y, M, D] = now.date.split("-").map(Number);
      const dow = (new Date(Date.UTC(Y, M - 1, D)).getUTCDay() + 6) % 7; // 0 = понедельник
      const weekStart = ymd(new Date(Date.UTC(Y, M - 1, D - dow)));
      const monthStart = now.date.slice(0, 8) + "01";
      const lastOfMonth = new Date(Date.UTC(Y, M, 0)).getUTCDate() === D;

      // что из двух сообщений ещё не отправлено
      const dayKey = { user_id: uid, coll: "sys", id: "remind" };
      const weekKey = { user_id: uid, coll: "sys", id: "week" };
      let doDay = r.on === true;
      let doWeek = r.week === true && dow === 6;
      if (doDay) {
        const last = await sb.from("docs").select("data").match(dayKey).maybeSingle();
        if (last.data && isObj(last.data.data) && last.data.data.last === now.date) doDay = false;
      }
      if (doWeek) {
        const last = await sb.from("docs").select("data").match(weekKey).maybeSingle();
        if (last.data && isObj(last.data.data) && last.data.data.last === weekStart) doWeek = false;
      }
      if (!doDay && !doWeek) continue;
      const stamp = new Date().toISOString();
      if (doDay) await sb.from("docs").upsert({ ...dayKey, data: { last: now.date }, updated_at: stamp });
      if (doWeek) await sb.from("docs").upsert({ ...weekKey, data: { last: weekStart }, updated_at: stamp });

      const from = weekStart < monthStart ? weekStart : monthStart;
      const ch = await sb.from("docs").select("id,data").eq("user_id", uid).eq("coll", "channels").limit(500);
      const dy = await sb.from("docs").select("id,data").eq("user_id", uid).eq("coll", "days").gte("id", from).lte("id", now.date).limit(100);
      if (ch.error || dy.error) continue;
      const cnt: Record<string, { day: number; week: number; month: number; money: number }> = {};
      const at = (id: string) => (cnt[id] ??= { day: 0, week: 0, month: 0, money: 0 });
      let weekPosts = 0;
      let weekMoney = 0;
      for (const d of dy.data ?? []) {
        const posts = isObj(d.data) && isObj(d.data.posts) ? d.data.posts : {};
        for (const k of Object.keys(posts)) {
          const p = posts[k];
          if (!isObj(p) || p.del) continue;
          const c = at(String(p.ch || ""));
          if (d.id === now.date) c.day++;
          if (d.id >= weekStart) { c.week++; weekPosts++; }
          if (d.id >= monthStart) c.month++;
        }
        const income = isObj(d.data) && isObj(d.data.income) ? d.data.income : {};
        for (const k of Object.keys(income)) {
          const x = income[k];
          if (!isObj(x) || x.del || d.id < weekStart) continue;
          const a = Number(x.amt) || 0;
          at(String(x.ch || "")).money += a;
          weekMoney += a;
        }
      }
      const kb = { inline_keyboard: [[{ text: "Открыть 24 SYSTEM", web_app: { url: APP_URL } }]] };
      const chans = (ch.data ?? []).map((c) => {
        const cd = isObj(c.data) ? c.data : {};
        return {
          id: String(c.id),
          name: String(cd.name || "Канал").slice(0, 60),
          plan: Math.max(0, Number(cd.plan) || 0),
          per: cd.per === "week" || cd.per === "month" ? String(cd.per) : "day",
          n: cnt[String(c.id)] ?? { day: 0, week: 0, month: 0, money: 0 },
        };
      });

      if (doDay) {
        const lines: string[] = [];
        for (const c of chans) {
          if (!c.plan) continue;
          if (c.per === "day" && c.n.day < c.plan) lines.push("• " + c.name + ": " + c.n.day + " из " + c.plan + " сегодня");
          if (c.per === "week" && dow === 6 && c.n.week < c.plan) lines.push("• " + c.name + ": " + c.n.week + " из " + c.plan + " за неделю");
          if (c.per === "month" && lastOfMonth && c.n.month < c.plan) lines.push("• " + c.name + ": " + c.n.month + " из " + c.plan + " за месяц");
        }
        if (lines.length && await tgCall(token, "sendMessage", {
          chat_id: uid,
          text: "Не всё выложено по плану:\n\n" + lines.slice(0, 25).join("\n"),
          reply_markup: kb,
        })) sent++;
      }
      if (doWeek) {
        const top = chans.filter((c) => c.n.week > 0 || c.n.money > 0)
          .sort((a, b) => b.n.money - a.n.money || b.n.week - a.n.week).slice(0, 15)
          .map((c) => "• " + c.name + ": " + c.n.week + " рол., " + usd(c.n.money));
        const lag: string[] = [];
        for (const c of chans) {
          if (!c.plan) continue;
          if (c.per === "day" && c.n.week < c.plan * 7) lag.push("• " + c.name + ": " + c.n.week + " из " + c.plan * 7);
          if (c.per === "week" && c.n.week < c.plan) lag.push("• " + c.name + ": " + c.n.week + " из " + c.plan);
        }
        const none = at("").money;
        let text = "Итог недели\n\nРоликов: " + weekPosts + "\nДоход: " + usd(weekMoney);
        if (top.length) text += "\n\nПо каналам:\n" + top.join("\n");
        if (none > 0) text += "\n• Без канала: " + usd(none);
        text += lag.length ? "\n\nНедобор по плану:\n" + lag.slice(0, 15).join("\n") : "\n\nПлан по всем каналам закрыт.";
        if (await tgCall(token, "sendMessage", { chat_id: uid, text, reply_markup: kb })) sent++;
      }
    } catch (e) {
      console.error(e);
    }
  }
  return { checked: users.size, sent };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const token = Deno.env.get("BOT_TOKEN") ?? "";
  const url = new URL(req.url);

  // Разовая настройка бота: вебхук, кнопка меню, команда /start.
  if (req.method === "GET") {
    const probe = url.searchParams.get("probe");
    if (probe) {
      try {
        const a = await channelAvatar(probe);
        return json("error" in a ? { ok: false, error: a.error } : { ok: true, bytes: a.bytes.length, type: a.type });
      } catch (_e) {
        return json({ ok: false, error: "fetch_failed" });
      }
    }
    if (url.searchParams.has("cron")) {
      if (!token) return json({ ok: false, error: "no_bot_token" }, 500);
      try {
        return json({ ok: true, ...(await runReminders(token)) });
      } catch (e) {
        console.error(e);
        return json({ ok: false, error: "server" }, 500);
      }
    }
    if (!url.searchParams.has("setup")) return json({ ok: true, service: "24 SYSTEM" });
    if (!token) return json({ ok: false, error: "no_bot_token" }, 500);
    const hook = SB_URL + "/functions/v1/api";
    const webhook = await tgCall(token, "setWebhook", {
      url: hook,
      secret_token: await hookSecret(token),
      allowed_updates: ["message"],
    });
    const menu = await tgCall(token, "setChatMenuButton", {
      menu_button: { type: "web_app", text: "24 SYSTEM", web_app: { url: APP_URL } },
    });
    const commands = await tgCall(token, "setMyCommands", {
      commands: [{ command: "start", description: "Открыть 24 SYSTEM" }],
    });
    return json({ ok: webhook && menu && commands, webhook, menu, commands });
  }
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!token) return json({ error: "no_bot_token" }, 500);

  let raw = "";
  let body: Record<string, unknown>;
  try {
    raw = await req.text();
    if (raw.length > 600000) return json({ error: "too_large" }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  // Сообщения от Telegram (вебхук).
  const hs = req.headers.get("x-telegram-bot-api-secret-token");
  if (hs !== null) {
    if (!same(hs, await hookSecret(token))) return json({ error: "auth" }, 401);
    const msg = isObj(body.message) ? body.message : null;
    const chat = msg && isObj(msg.chat) ? msg.chat : null;
    if (msg && chat && chat.type === "private" && typeof msg.text === "string") {
      await tgCall(token, "sendMessage", {
        chat_id: chat.id,
        text: "24 SYSTEM: каналы, выкладка роликов и доход в одном месте.\n\nДобавь каналы, отмечай ролики кнопкой +1 и записывай доход. Данные привязаны к твоему Telegram и видны только тебе.",
        reply_markup: { inline_keyboard: [[{ text: "Открыть 24 SYSTEM", web_app: { url: APP_URL } }]] },
      });
    }
    return json({ ok: true });
  }

  const uid = await verify(token, body.initData);
  if (!uid) return json({ error: "auth" }, 401);
  const op = String(body.op || "");

  try {
    if (op === "load") {
      const { data, error } = await sb.from("docs").select("coll,id,data").eq("user_id", uid).neq("coll", "sys").limit(MAX_DOCS + 100);
      if (error) throw error;
      return json({ docs: data ?? [] });
    }
    if (op === "fetch_avatar") {
      const a = await channelAvatar(String(body.url || "")).catch(() => ({ error: "fetch_failed" }));
      if ("error" in a) return json({ error: a.error }, 422);
      return json({ b64: toB64(a.bytes), type: a.type });
    }
    const coll = String(body.coll || "");
    const id = String(body.id || "");
    if (!COLLS.has(coll) || !ID_RE.test(id)) return json({ error: "bad_path" }, 400);
    const key = { user_id: uid, coll, id };

    if (op === "delete") {
      const { error } = await sb.from("docs").delete().match(key);
      if (error) throw error;
      return json({ ok: true });
    }
    if (op === "set" || op === "update") {
      if (!isObj(body.data)) return json({ error: "bad_data" }, 400);
      const cur = await sb.from("docs").select("data").match(key).maybeSingle();
      if (cur.error) throw cur.error;
      if (!cur.data) {
        const { count, error } = await sb.from("docs").select("id", { count: "exact", head: true }).eq("user_id", uid);
        if (error) throw error;
        if ((count ?? 0) >= MAX_DOCS) return json({ error: "quota" }, 409);
      }
      const data = op === "update" && cur.data && isObj(cur.data.data) ? deep(cur.data.data, body.data) : body.data;
      if (coll === "avatars") {
        const u = (data as Record<string, unknown>).u;
        if (typeof u !== "string" || !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(u) || u.length > 20000) {
          return json({ error: "bad_image" }, 400);
        }
      }
      if (JSON.stringify(data).length > MAX_DOC) return json({ error: "quota" }, 409);
      const { error } = await sb.from("docs").upsert({ ...key, data, updated_at: new Date().toISOString() });
      if (error) throw error;
      return json({ ok: true });
    }
    return json({ error: "bad_op" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "server" }, 500);
  }
});
