import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Wallet } from "ethers";
import { openStore } from "../server/store.mjs";
import { service } from "../server/service.mjs";
import { authority } from "../server/network.mjs";
import { isoHours, camaraProvider, twilioProvider, simSwapFrom } from "../server/simswap.mjs";

const answer = (body, ok = true) => {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return { ok, status: ok ? 200 : 503, json: async () => body };
  };
  return { f, calls };
};

test("ISO 8601 durations become hours", () => {
  assert.equal(isoHours("PT15282H33M44S").toFixed(2), "15282.56");
  assert.equal(isoHours("P2DT3H"), 51);
  assert.equal(isoHours("PT30M"), 0.5);
  assert.equal(isoHours("soon"), null);
});

test("CAMARA: the standard check request, with the window in hours", async () => {
  const a = answer({ swapped: true });
  const p = camaraProvider({ url: "https://op.example/sim-swap/v0/", token: "tok", fetch: a.f });
  assert.equal(await p.swappedWithin("+2348012345678", 168), true);
  assert.equal(a.calls[0].url, "https://op.example/sim-swap/v0/check");
  assert.equal(a.calls[0].init.method, "POST");
  assert.equal(a.calls[0].init.headers.authorization, "Bearer tok");
  assert.deepEqual(a.calls[0].body, { phoneNumber: "+2348012345678", maxAge: 168 });
  // Nokia Network as Code through RapidAPI: its key and host headers instead.
  const r = answer({ swapped: false });
  await camaraProvider({ url: "https://network-as-code.p-eu.rapidapi.com/passthrough/camara/v1/sim-swap/sim-swap/v0", rapidApiKey: "rk", fetch: r.f }).swappedWithin("+254712345678", 24);
  assert.equal(r.calls[0].init.headers["x-rapidapi-key"], "rk");
  assert.equal(r.calls[0].init.headers["x-rapidapi-host"], "network-as-code.p-eu.rapidapi.com");
  await assert.rejects(camaraProvider({ url: "https://op.example", fetch: answer({}).f }).swappedWithin("+1", 1), /no answer/);
  await assert.rejects(camaraProvider({ url: "https://op.example", fetch: answer({}, false).f }).swappedWithin("+1", 1), /answered 503/);
});

test("Twilio: how long ago the SIM changed, against the window", async () => {
  const recent = answer({ sim_swap: { last_sim_swap: { swapped_period: "PT10H" } } });
  assert.equal(await twilioProvider({ sid: "AC1", token: "t", fetch: recent.f }).swappedWithin("+2348012345678", 168), true);
  assert.match(recent.calls[0].url, /^https:\/\/lookups\.twilio\.com\/v2\/PhoneNumbers\/%2B2348012345678\?Fields=sim_swap$/);
  assert.equal(recent.calls[0].init.headers.authorization, "Basic " + Buffer.from("AC1:t").toString("base64"));
  const old = answer({ sim_swap: { last_sim_swap: { swapped_period: "P400D" } } });
  assert.equal(await twilioProvider({ sid: "a", token: "b", fetch: old.f }).swappedWithin("+1", 168), false);
  await assert.rejects(twilioProvider({ sid: "a", token: "b", fetch: answer({ sim_swap: { error_code: 60606 } }).f }).swappedWithin("+1", 1), /60606/);
});

test("nothing is checked until a provider is set, and a failed check says so", async () => {
  assert.equal(simSwapFrom({}), null);
  const s = simSwapFrom({ SIMSWAP_URL: "https://op.example", SIMSWAP_TOKEN: "t", SIMSWAP_MAX_AGE_HOURS: "72" }, answer({}, false).f);
  assert.equal(s.hours, 72);
  assert.equal(s.strict, false);
  assert.match((await s.check("+1")).error, /503/);
  assert.equal(simSwapFrom({ TWILIO_ACCOUNT_SID: "a", TWILIO_AUTH_TOKEN: "b", SIMSWAP_STRICT: "on" }).strict, true);
});

// The service: a recent swap means no code, until the organiser allows it.
function fixture(result, strict = false) {
  let time = 1780000000;
  const store = openStore(":memory:", randomBytes(32));
  const chain = new Map(),
    sms = [];
  const live = { read: async (id) => chain.get(id), send: async (to, text) => sms.push({ to, text }), accepted: "sent" };
  const checks = [];
  const simSwap = { name: "Test network", hours: 168, strict, check: async (phone) => (checks.push(phone), result()) };
  const app = service({ store, authority: authority(randomBytes(32)), live, config: { origin: "https://example.org", simSwap }, clock: () => time });
  const linkFor = (id) => id.slice(2) + "." + store.sign("invite:" + id);
  return { app, store, chain, sms, checks, linkFor, tick: (n) => (time += n) };
}
async function funded(f) {
  const row = await f.app.create("organiser", { phone: "+2348012345678", note: "Speaker", amount: "2", seconds: 86400, requestKey: randomUUID(), sender: Wallet.createRandom().address });
  f.chain.set(row.id, { ...row, state: "funded" });
  await f.app.list("organiser");
  return row;
}

test("a SIM changed this week gets no code; the organiser can allow it after checking", async () => {
  const f = fixture(() => ({ swapped: true }));
  const row = await funded(f);
  const link = f.linkFor(row.id);
  await assert.rejects(f.app.code(link), (e) => e.status === 423 && /SIM card changed in the last 7 days/.test(e.message));
  assert.equal(f.sms.length, 0, "no code went out");
  assert.deepEqual(f.checks, ["+2348012345678"]);
  const seen = (await f.app.list("organiser")).rows.find((r) => r.id === row.id);
  assert.equal(seen.simCheck.swapped, true);
  assert.equal(seen.simCheck.provider, "Test network");
  const allowed = await f.app.allowSim("organiser", row.id);
  assert.ok(allowed.simAllowed.at);
  await f.app.code(link);
  assert.equal(f.sms.length, 1);
  assert.match(f.sms[0].text, /collection code: \d{6}/);
  await assert.rejects(f.app.allowSim("someone else", row.id), /unavailable/);
});

test("no recent swap: the code goes out, and the answer is reused for ten minutes", async () => {
  const f = fixture(() => ({ swapped: false }));
  const row = await funded(f);
  const link = f.linkFor(row.id);
  await f.app.code(link);
  f.tick(31);
  await f.app.code(link);
  assert.equal(f.sms.length, 2);
  assert.equal(f.checks.length, 1, "one network check for both codes");
  await assert.rejects(f.app.allowSim("organiser", row.id), /no SIM change/);
});

test("when the network can't answer, the code goes out unless strict", async () => {
  const open = fixture(() => ({ error: "timeout" }));
  await open.app.code(open.linkFor((await funded(open)).id));
  assert.equal(open.sms.length, 1);
  const strict = fixture(() => ({ error: "timeout" }), true);
  await assert.rejects(strict.app.code(strict.linkFor((await funded(strict)).id)), (e) => e.status === 503);
  assert.equal(strict.sms.length, 0);
});
