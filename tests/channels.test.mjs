import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Wallet } from "ethers";
import { openStore } from "../server/store.mjs";
import { service } from "../server/service.mjs";
import { authority } from "../server/network.mjs";
import { whatsappChannel, emailChannel, telegramChannel, emailAddress } from "../server/channels.mjs";

// A fake fetch that records each call and answers like the provider.
function recorder(ok = true) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok, status: ok ? 200 : 401, json: async () => ({ ok }) };
  };
  return { calls, fetchImpl };
}

test("each channel stays off until its own token is set", () => {
  assert.equal(whatsappChannel({}), null);
  assert.equal(whatsappChannel({ WHATSAPP_TOKEN: "t" }), null);
  assert.equal(emailChannel({ RESEND_API_KEY: "k" }), null);
  assert.equal(telegramChannel({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_BOT_NAME: "bot", TELEGRAM_WEBHOOK_SECRET: "short" }), null);
  assert.ok(telegramChannel({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_BOT_NAME: "bot", TELEGRAM_WEBHOOK_SECRET: "a".repeat(32) }));
});

test("WhatsApp and email send the provider's own request shapes", async () => {
  const wa = recorder();
  await whatsappChannel({ WHATSAPP_TOKEN: "tok", WHATSAPP_PHONE_ID: "123" }, wa.fetchImpl).send("+2348012345678", "hello");
  assert.equal(wa.calls[0].url, "https://graph.facebook.com/v21.0/123/messages");
  assert.equal(wa.calls[0].init.headers.Authorization, "Bearer tok");
  assert.deepEqual(wa.calls[0].body, { messaging_product: "whatsapp", to: "2348012345678", type: "text", text: { body: "hello", preview_url: true } });
  // Outside a 24-hour conversation WhatsApp needs an approved template.
  const tpl = recorder();
  await whatsappChannel({ WHATSAPP_TOKEN: "tok", WHATSAPP_PHONE_ID: "123", WHATSAPP_TEMPLATE: "clainova" }, tpl.fetchImpl).send("+2348012345678", "hello");
  assert.equal(tpl.calls[0].body.template.name, "clainova");
  assert.equal(tpl.calls[0].body.template.components[0].parameters[0].text, "hello");
  const mail = recorder();
  await emailChannel({ RESEND_API_KEY: "key", MAIL_FROM: "Clainova <pay@example.org>" }, mail.fetchImpl).send("a@example.org", "Subject", "Body");
  assert.equal(mail.calls[0].url, "https://api.resend.com/emails");
  assert.deepEqual(mail.calls[0].body, { from: "Clainova <pay@example.org>", to: ["a@example.org"], subject: "Subject", text: "Body" });
  const refused = recorder(false);
  await assert.rejects(emailChannel({ RESEND_API_KEY: "k", MAIL_FROM: "x@y.z" }, refused.fetchImpl).send("a@b.co", "s", "t"), /refused the message \(401\)/);
  assert.equal(emailAddress("a@example.org"), "a@example.org");
  for (const bad of ["no-at.example.org", "a@b", "a b@c.de", "<a@b.cd>", "a@b.c", 5]) assert.equal(emailAddress(bad), null);
});

function fixture() {
  let time = 1780000000;
  const store = openStore(":memory:", randomBytes(32));
  const chain = new Map(),
    sms = [];
  const live = { read: async (id) => chain.get(id), send: async (to, text) => sms.push({ to, text }), accepted: "sent" };
  const wa = recorder(),
    mail = recorder(),
    tg = recorder();
  const env = {
    WHATSAPP_TOKEN: "w",
    WHATSAPP_PHONE_ID: "1",
    RESEND_API_KEY: "r",
    MAIL_FROM: "pay@example.org",
    TELEGRAM_BOT_TOKEN: "t",
    TELEGRAM_BOT_NAME: "ClainovaBot",
    TELEGRAM_WEBHOOK_SECRET: "s".repeat(32),
  };
  const channels = {
    whatsapp: whatsappChannel(env, wa.fetchImpl),
    email: emailChannel(env, mail.fetchImpl),
    telegram: telegramChannel(env, tg.fetchImpl),
  };
  const app = service({ store, authority: authority(randomBytes(32)), live, config: { origin: "https://example.org", channels }, clock: () => time });
  const linkFor = (id) => id.slice(2) + "." + store.sign("invite:" + id);
  return { app, store, chain, sms, wa, mail, tg, linkFor, tick: (n) => (time += n) };
}
async function funded(f, extra = {}) {
  const row = await f.app.create("organiser", {
    phone: "+2348012345678",
    note: "Speaker",
    amount: "2",
    seconds: 86400,
    requestKey: randomUUID(),
    sender: Wallet.createRandom().address,
    ...extra,
  });
  f.chain.set(row.id, { ...row, state: "funded" });
  await f.app.list("organiser");
  return row;
}

test("the invitation goes by SMS, WhatsApp and email; the code only to the phone", async () => {
  const f = fixture();
  const row = await funded(f, { email: "guest@example.org" });
  assert.ok(f.store.get(row.id).email && !f.store.get(row.id).email.includes("guest"), "email stored encrypted");
  const sent = await f.app.deliver("organiser", row.id);
  assert.equal(sent.delivery, "accepted by SMS and WhatsApp and email");
  assert.equal(f.sms.length, 1);
  assert.equal(f.wa.calls[0].body.to, "2348012345678");
  assert.equal(f.mail.calls[0].body.to[0], "guest@example.org");
  assert.match(f.mail.calls[0].body.text, /https:\/\/example\.org\/c\//);
  assert.doesNotMatch(f.mail.calls[0].body.text, /collection code/);
  // A code by WhatsApp, to the invitation's number.
  const link = f.linkFor(row.id);
  await f.app.code(link, "whatsapp");
  assert.match(f.wa.calls[1].body.text.body, /Clainova collection code: \d{6}/);
  assert.equal(f.sms.length, 1, "no SMS for a WhatsApp code");
  // The page learns which channels are on.
  const page = await f.app.open(link);
  assert.equal(page.channels.whatsapp, true);
  assert.match(page.channels.telegram, /^https:\/\/t\.me\/ClainovaBot\?start=[A-Za-z0-9_-]{43}_[0-9a-f]{16}$/);
});

test("the invitation counts as sent when SMS fails but WhatsApp accepts it", async () => {
  const f = fixture();
  const row = await funded(f);
  f.sms.push = () => {
    throw Error("gateway down");
  };
  const sent = await f.app.deliver("organiser", row.id);
  assert.equal(sent.delivery, "accepted by WhatsApp");
});

test("Telegram sends the code only to the account whose own number matches", async () => {
  const f = fixture();
  const row = await funded(f);
  const start = (await f.app.open(f.linkFor(row.id))).channels.telegram.split("start=")[1];
  const said = () => f.tg.calls.at(-1).body.text;
  const msg = (from, extra) => ({ message: { chat: { id: from, type: "private" }, from: { id: from }, ...extra } });
  // A forged start parameter finds nothing.
  await f.app.telegram(msg(7, { text: "/start " + start.slice(0, -1) + (start.endsWith("0") ? "1" : "0") }));
  assert.match(said(), /not open/);
  // A contact before /start is not accepted.
  await f.app.telegram(msg(7, { contact: { phone_number: "2348012345678", user_id: 7 } }));
  assert.match(said(), /Open your invitation again/);
  // Someone else's saved contact is refused.
  await f.app.telegram(msg(7, { text: "/start " + start }));
  assert.equal(f.tg.calls.at(-1).body.reply_markup.keyboard[0][0].request_contact, true);
  await f.app.telegram(msg(7, { contact: { phone_number: "2348012345678", user_id: 99 } }));
  assert.match(said(), /your own number/);
  // A different number gets no code.
  await f.app.telegram(msg(7, { text: "/start " + start }));
  await f.app.telegram(msg(7, { contact: { phone_number: "2348000000000", user_id: 7 } }));
  assert.match(said(), /does not match/);
  assert.equal(f.store.get(row.id).pin, undefined);
  // The right number, shared by its own account, gets a code that verifies.
  await f.app.telegram(msg(7, { text: "/start " + start }));
  await f.app.telegram(msg(7, { contact: { phone_number: "+234 801 234 5678", user_id: 7 } }));
  const pin = /code: (\d{6})/.exec(said())[1];
  const { token } = await f.app.verify(f.linkFor(row.id), pin);
  assert.ok(token);
  // Group chats are ignored.
  const before = f.tg.calls.length;
  await f.app.telegram({ message: { chat: { id: 8, type: "group" }, from: { id: 8 }, text: "/start " + start } });
  assert.equal(f.tg.calls.length, before);
});

test("without channel tokens, invitations stay SMS only", async () => {
  let time = 1780000000;
  const chain = new Map();
  const app = service({
    store: openStore(":memory:", randomBytes(32)),
    authority: authority(randomBytes(32)),
    live: { read: async (id) => chain.get(id), send: async () => {}, accepted: "sent" },
    config: { origin: "https://example.org" },
    clock: () => time,
  });
  const row = await app.create("organiser", { phone: "+2348012345678", note: "", amount: "2", seconds: 86400, requestKey: randomUUID(), sender: Wallet.createRandom().address, email: "x@example.org" });
  assert.equal(row.email, undefined);
  chain.set(row.id, { ...row, state: "funded" });
  await app.list("organiser");
  assert.equal((await app.deliver("organiser", row.id)).delivery, "sent");
  await assert.rejects(app.telegram({}), /unavailable/);
});
