// Delivery channels besides SMS. Each turns on only when its token is set, so a
// server without them behaves exactly as before.
//
//   WhatsApp (Meta's WhatsApp Cloud API): WHATSAPP_TOKEN, WHATSAPP_PHONE_ID and,
//     for messages outside a 24-hour conversation, WHATSAPP_TEMPLATE (a template
//     with one body parameter). The account is tied to the same phone number,
//     so it may carry the invitation and the collection code.
//   Email (Resend): RESEND_API_KEY and MAIL_FROM. An email address proves
//     nothing about a phone number, so email carries the invitation link only,
//     never a code.
//   Telegram (Bot API): TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_NAME and
//     TELEGRAM_WEBHOOK_SECRET. Telegram cannot message a number first, so the
//     recipient opens the bot from the invitation and shares their contact;
//     Telegram vouches that the number is the account's own, and the bot sends
//     the code only when it matches the invitation's number.
import { requireThat } from "./common.mjs";

const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function call(fetchImpl, url, init, what) {
  let res;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15000) });
  } catch {
    requireThat(false, what + " could not be reached. Try again shortly.", 502);
  }
  requireThat(res.ok, what + " refused the message (" + res.status + ").", 502);
  return res.json().catch(() => ({}));
}

export function whatsappChannel(env, fetchImpl = fetch) {
  if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_ID) return null;
  const url = "https://graph.facebook.com/v21.0/" + encodeURIComponent(env.WHATSAPP_PHONE_ID) + "/messages";
  return {
    name: "whatsapp",
    async send(to, text) {
      const body = env.WHATSAPP_TEMPLATE
        ? {
            messaging_product: "whatsapp",
            to: to.replace(/^\+/, ""),
            type: "template",
            template: {
              name: env.WHATSAPP_TEMPLATE,
              language: { code: env.WHATSAPP_LANGUAGE || "en" },
              components: [{ type: "body", parameters: [{ type: "text", text }] }],
            },
          }
        : { messaging_product: "whatsapp", to: to.replace(/^\+/, ""), type: "text", text: { body: text, preview_url: true } };
      await call(fetchImpl, url, { ...json(body), headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.WHATSAPP_TOKEN } }, "WhatsApp");
    },
  };
}

export function emailChannel(env, fetchImpl = fetch) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return null;
  return {
    name: "email",
    async send(to, subject, text) {
      await call(
        fetchImpl,
        "https://api.resend.com/emails",
        { ...json({ from: env.MAIL_FROM, to: [to], subject, text }), headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.RESEND_API_KEY } },
        "Email",
      );
    },
  };
}

export function telegramChannel(env, fetchImpl = fetch) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_BOT_NAME || !/^[A-Za-z0-9_-]{16,}$/.test(env.TELEGRAM_WEBHOOK_SECRET || "")) return null;
  const api = (method, body) => call(fetchImpl, "https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/" + method, json(body), "Telegram");
  return {
    name: "telegram",
    secret: env.TELEGRAM_WEBHOOK_SECRET,
    link: (token) => "https://t.me/" + env.TELEGRAM_BOT_NAME + "?start=" + token,
    register: (url) => api("setWebhook", { url, secret_token: env.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ["message"] }),
    say: (chatId, text) => api("sendMessage", { chat_id: chatId, text, reply_markup: { remove_keyboard: true } }),
    askContact: (chatId, text) =>
      api("sendMessage", {
        chat_id: chatId,
        text,
        reply_markup: { keyboard: [[{ text: "Share my phone number", request_contact: true }]], one_time_keyboard: true, resize_keyboard: true },
      }),
  };
}

export const emailAddress = (value) =>
  typeof value === "string" && value.length <= 120 && /^[^\s@<>"]+@[^\s@<>"]+\.[A-Za-z]{2,}$/.test(value) ? value.trim() : null;
