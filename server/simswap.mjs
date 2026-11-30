// SIM-swap check before a collection code is sent. Whoever holds the SIM gets
// the code, so a number whose SIM changed days ago is the one Clainova should
// not trust on its own (see README, "Phone-number limit"). Before texting a
// code, the server asks the mobile network whether the number's SIM changed
// within `maxAgeHours`; if it did, no code is sent and the organiser has to
// confirm with the recipient another way first.
//
// Providers (set one; nothing is checked otherwise):
//   CAMARA SIM Swap API, the GSMA Open Gateway standard many operators and
//   aggregators expose (POST {base}/check {phoneNumber, maxAge} -> {swapped}):
//     SIMSWAP_URL=https://…/sim-swap/v0   SIMSWAP_TOKEN=…  (Bearer)
//     or, through RapidAPI (Nokia Network as Code): SIMSWAP_RAPIDAPI_KEY=…
//   Twilio Lookup v2, sim_swap package:
//     TWILIO_ACCOUNT_SID=…  TWILIO_AUTH_TOKEN=…
//   SIMSWAP_MAX_AGE_HOURS (default 168, a week); SIMSWAP_STRICT=on refuses to
//   send a code when the check itself fails.

/** Hours in an ISO 8601 duration such as P2DT3H or PT15282H33M44S. */
export function isoHours(duration) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(String(duration || ""));
  if (!m) return null;
  return Number(m[1] || 0) * 24 + Number(m[2] || 0) + Number(m[3] || 0) / 60 + Number(m[4] || 0) / 3600;
}

export function camaraProvider({ url, token, rapidApiKey, fetch: f = fetch }) {
  const base = url.replace(/\/$/, "");
  const headers = { "content-type": "application/json", accept: "application/json" };
  if (token) headers.authorization = "Bearer " + token;
  if (rapidApiKey) Object.assign(headers, { "x-rapidapi-key": rapidApiKey, "x-rapidapi-host": new URL(base).host });
  return {
    name: "CAMARA SIM Swap (" + new URL(base).host + ")",
    async swappedWithin(phone, hours) {
      const res = await f(base + "/check", {
        method: "POST",
        headers,
        body: JSON.stringify({ phoneNumber: phone, maxAge: Math.min(2400, Math.max(1, Math.round(hours))) }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw Error("SIM check answered " + res.status);
      const body = await res.json();
      if (typeof body.swapped !== "boolean") throw Error("SIM check gave no answer");
      return body.swapped;
    },
  };
}

export function twilioProvider({ sid, token, fetch: f = fetch }) {
  const auth = "Basic " + Buffer.from(sid + ":" + token).toString("base64");
  return {
    name: "Twilio Lookup (sim_swap)",
    async swappedWithin(phone, hours) {
      const res = await f("https://lookups.twilio.com/v2/PhoneNumbers/" + encodeURIComponent(phone) + "?Fields=sim_swap", {
        headers: { authorization: auth },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw Error("SIM check answered " + res.status);
      const swap = (await res.json()).sim_swap;
      if (swap?.error_code) throw Error("SIM check unavailable for this number (" + swap.error_code + ")");
      const ago = isoHours(swap?.last_sim_swap?.swapped_period);
      if (ago === null) {
        if (swap?.last_sim_swap && typeof swap.last_sim_swap.swapped_in_period === "boolean") return swap.last_sim_swap.swapped_in_period;
        throw Error("SIM check gave no answer");
      }
      return ago <= hours;
    },
  };
}

/** The configured check, or null when no provider is set. */
export function simSwapFrom(env, f = fetch) {
  const hours = Number(env.SIMSWAP_MAX_AGE_HOURS || 168);
  const provider = env.SIMSWAP_URL
    ? camaraProvider({ url: env.SIMSWAP_URL, token: env.SIMSWAP_TOKEN, rapidApiKey: env.SIMSWAP_RAPIDAPI_KEY, fetch: f })
    : env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN
      ? twilioProvider({ sid: env.TWILIO_ACCOUNT_SID, token: env.TWILIO_AUTH_TOKEN, fetch: f })
      : null;
  if (!provider) return null;
  return {
    name: provider.name,
    hours,
    strict: env.SIMSWAP_STRICT === "on",
    /** { swapped: true|false } or { error } when the network could not say. */
    check: (phone) => provider.swappedWithin(phone, hours).then((swapped) => ({ swapped }), (err) => ({ error: err.message })),
  };
}
