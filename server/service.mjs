import { randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { getBytes, keccak256, verifyMessage, Wallet } from "ethers";
import {
  FEST,
  now,
  secret,
  hash,
  claimId,
  message,
  requireThat,
  address,
  paymentInput,
} from "./common.mjs";
import { senderId } from "./sponsor.mjs";
import { emailAddress } from "./channels.mjs";
import { phoneCommit, VEST_CHOICES, assetOf, FUSD, symbolOf } from "../web/escrow5.js";
const LOCAL_CONTRACT = "0x000000000000000000000000000000000000c1a1";
export const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  timingSafeEqual(Buffer.from(hash(a), "hex"), Buffer.from(hash(b), "hex"));
// Names the organiser and the reason, so an expected recipient can recognise
// the message. "test" appears because fUSD on Diana has no cash value.
export function invitationText(row, organiser) {
  const by = new Date(row.expiry * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return (
    (organiser || "An organiser") +
    " sent you " +
    row.amount / 1e6 +
    " test " +
    symbolOf(row.asset) +
    (row.vestSeconds ? ", paid out over " + row.vestSeconds / 86400 + " days," : "") +
    (row.note ? " for " + row.note : "") +
    ". Collect with Clainova by " +
    by +
    ": "
  );
}
export function service({ store, authority, live, config, clock = now }) {
  // WhatsApp, email and Telegram, each present only when its token is set.
  const channels = config.channels || {};
  // Telegram chats waiting to share a contact: chat id -> payment id.
  const telegramChats = new Map();
  const local = !live,
    chain = local ? 31337 : 9800,
    contract = config.contract || LOCAL_CONTRACT,
    // ClainovaClaimsV4 needs a link secret; the version comes from the contract.
    version = live?.version || 3;
  // The link secret of a V4 payment, derived from the server's data key so it
  // survives restarts. The escrow stores only keccak256 of it; the secret travels
  // in the invitation link's #fragment, which browsers never send to a server.
  const secretFor = (id) => "0x" + store.sign("link-secret:" + id);
  const fragment = (id) => (version >= 4 ? "#k=" + secretFor(id).slice(2) : "");
  // V5: keccak256 of the number and a salt only this service and the organiser
  // know, stored on chain with the payment and bound into every attestation.
  const phoneSaltFor = (id) => "0x" + store.sign("phone-salt:" + id);
  const phoneCommitFor = (id, phone) => phoneCommit(phone || "demo", phoneSaltFor(id));
  const locks = new Set();
  async function locked(key, fn) {
    requireThat(
      !locks.has(key),
      "Request in progress. Try again shortly.",
      409,
    );
    locks.add(key);
    try {
      return await fn();
    } finally {
      locks.delete(key);
    }
  }
  const linkFor = (id) => id.slice(2) + "." + store.sign("invite:" + id);
  function fromLink(link) {
    const id = "0x" + String(link).slice(0, 64);
    requireThat(equal(link, linkFor(id)), "Invitation unavailable.", 404);
    const row = store.get(id);
    requireThat(row, "Invitation unavailable.", 404);
    return row;
  }
  const active = (row) =>
    requireThat(
      row.state === "funded" && row.expiry > clock(),
      "This payment is closed or has expired.",
      409,
    );
  const mine = (owner, id) => {
    const row = store.get(id);
    requireThat(row && row.owner === owner, "Payment unavailable.", 404);
    return row;
  };
  function spendable(owner) {
    return (
      1000e6 -
      store
        .list(owner)
        .filter((r) => ["funded", "collected"].includes(r.state))
        .reduce((v, r) => v + r.amount, 0)
    );
  }
  // Fills in a settlement receipt the browser never reported. Runs at most once
  // a minute per payment and never delays or fails the page that triggered it.
  const searches = new Map();
  function recover(row, force) {
    const kind = { collected: "collection", refunded: "refund" }[row.state];
    if (!live?.recover || !kind || store.get(row.id).evidence?.[kind])
      return Promise.resolve();
    const last = searches.get(row.id);
    if (last && (last.running || (!force && clock() - last.at < 60)))
      return last.job;
    const search = { at: clock(), running: true };
    search.job = (async () => {
      try {
        const fact = await live.recover(row, kind);
        const current = store.get(row.id);
        if (fact && !current.evidence?.[kind])
          store.patch(row.id, {
            evidence: { ...current.evidence, [kind]: fact },
          });
      } finally {
        search.running = false;
      }
    })();
    search.job.catch(() => {});
    searches.set(row.id, search);
    return search.job;
  }
  async function sync(row) {
    if (!local) recover(row);
    // A V5 stream keeps paying out after collection, so keep reading it until done.
    const streaming = version >= 5 && row.state === "collected" && row.vestSeconds && (row.paid ?? 0) < row.amount;
    if (local || (["collected", "refunded"].includes(row.state) && !streaming)) return row;
    const p = await live.read(row.id);
    if (p.state !== "draft") {
      requireThat(
        p.amount === row.amount &&
          p.expiry === row.expiry &&
          p.sender === row.sender &&
          // V5: the same asset, schedule and phone commitment as this invitation,
          // so the verifier never attests for a payment bound to another number.
          (version < 5 ||
            (p.phoneCommit === row.phoneCommit &&
              p.asset.toLowerCase() === (row.asset || FUSD).toLowerCase() &&
              p.vestSeconds === (row.vestSeconds || 0))),
        "Deposit differs from invitation.",
        409,
      );
      if (version >= 5 && p.state === "collected" && (p.paid !== row.paid || p.payTo !== row.payTo))
        row = store.patch(row.id, { paid: p.paid, payTo: p.payTo, vestStart: p.vestStart });
      if (p.state !== row.state)
        return store.patch(row.id, {
          state: p.state,
          // A closed payment needs no number to text: keep only the sealed copy.
          ...(["collected", "refunded"].includes(p.state) && (row.sealed || row.texted) ? { phone: null } : {}),
          ...(p.state === "collected"
            ? { destination: p.destination, ended: clock() }
            : {}),
          ...(p.state === "refunded" ? { ended: clock() } : {}),
        });
    }
    return store.get(row.id);
  }
  function sealedCopy(text) {
    if (text == null || local) return undefined;
    requireThat(
      typeof text === "string" && text.length <= 6000 && /^qoreseal:[A-Za-z0-9_-]+$/.test(text),
      "Invalid sealed copy.",
    );
    return text;
  }
  function view(row, owner = false) {
    const {
      id,
      amount,
      note,
      state,
      expiry,
      created,
      opened,
      verified,
      destination,
      ended,
      sender,
      delivery,
    } = row;
    return {
      evidence: row.evidence || {},
      // Sealed with QoreSeal to keys on the chain registry. The service stores
      // them and cannot open them.
      notes: row.notes || [],
      ...(owner && row.sealed ? { sealed: row.sealed, phoneKept: !!row.phone } : {}),
      ...(owner && row.simCheck ? { simCheck: { at: row.simCheck.at, swapped: row.simCheck.swapped ?? null, error: row.simCheck.error, provider: row.simCheck.provider, hours: row.simCheck.hours }, simAllowed: row.simAllowed || null } : {}),
      observed:
        row.observed?.wallet === row.destination
          ? row.observed?.status
          : undefined,
      cohort: row.cohort,
      id,
      amount,
      note,
      state,
      expiry,
      created,
      opened,
      verified,
      destination,
      ended,
      sender,
      delivery,
      mask: row.demo && !row.texted
        ? owner
          ? "Sample number"
          : "Code on this page"
        : "•••• " + row.last4,
      demo: row.demo,
      ...(row.texted ? { texted: true } : {}),
      ...(version >= 5
        ? { asset: row.asset || FUSD, vestSeconds: row.vestSeconds || 0, vestStart: row.vestStart, paid: row.paid, payTo: row.payTo }
        : {}),
      ...(owner
        ? {
            salt: row.salt,
            link: local || row.demo ? linkFor(id) + fragment(id) : undefined,
            ...(version >= 4 ? { secretCommit: keccak256(secretFor(id)) } : {}),
            // The organiser can reveal the number and this salt to prove which
            // number a payment was for; the chain alone shows nothing.
            ...(version >= 5 ? { phoneCommit: row.phoneCommit, phoneSalt: phoneSaltFor(id) } : {}),
          }
        : {}),
    };
  }
  async function notify(row) {
    active(row);
    requireThat(!row.demo || row.texted, "Demo payments are not sent by SMS.", 409);
    return locked("sms:" + row.id, async () => {
      requireThat(
        store.limit("notify:" + row.id, 5, 3600, clock()),
        "Invitation retry limit reached.",
        429,
      );
      const sent = [];
      if (!local) {
        const text = invitationText(row, config.organiser) + config.origin + "/c/" + linkFor(row.id) + fragment(row.id);
        const phone = store.decrypt(row.phone);
        // SMS always; WhatsApp to the same number and email to the given address
        // when they are on. The invitation counts as sent if any one accepts it.
        const tries = [
          ["SMS", () => live.send(phone, text)],
          ...(channels.whatsapp ? [["WhatsApp", () => channels.whatsapp.send(phone, text)]] : []),
          ...(channels.email && row.email
            ? [["email", () => channels.email.send(store.decrypt(row.email), "A payment for you on Clainova", text + "\n\nYou will confirm your phone number with a code before collecting.")]]
            : []),
        ];
        const results = await Promise.allSettled(tries.map(([, send]) => send()));
        results.forEach((r, i) => r.status === "fulfilled" && sent.push(tries[i][0]));
        if (!sent.length) throw results[0].reason;
      }
      return store.patch(row.id, {
        delivery: local
          ? "local inbox"
          : sent.length === 1 && sent[0] === "SMS"
            ? live.accepted || "accepted by SMS provider"
            : "accepted by " + sent.join(" and "),
      });
    });
  }
  // One code for one payment, whichever channel carries it.
  function issueCode(row) {
    active(row);
    requireThat(
      !row.nextCode || clock() >= row.nextCode,
      "Please wait before requesting another code.",
      429,
    );
    requireThat(
      store.limit("otp:" + row.id, 5, 3600, clock()),
      "Code request limit reached.",
      429,
    );
    const pin = String(randomInt(0, 1000000)).padStart(6, "0");
    store.patch(row.id, {
      pin: store.sign(row.id + ":" + pin),
      pinUntil: clock() + 300,
      attempts: 0,
      nextCode: clock() + 30,
    });
    return pin;
  }
  const codeText = (pin) => "Clainova collection code: " + pin + ". Valid for five minutes. Do not share it.";
  // Before a real code goes out: did this number's SIM change recently? Whoever
  // holds the SIM gets the code, so a fresh swap is refused until the organiser
  // confirms with the recipient another way (server/simswap.mjs).
  async function simGuard(row, phone) {
    const sim = config.simSwap;
    if (!sim || local || (row.demo && !row.texted)) return;
    if (row.simAllowed) return;
    const fresh = row.simCheck && clock() - row.simCheck.at < 600 && !row.simCheck.error;
    const r = fresh ? row.simCheck : { ...(await sim.check(phone)), at: clock(), provider: sim.name, hours: sim.hours };
    if (!fresh) store.patch(row.id, { simCheck: r });
    requireThat(
      r.swapped !== true,
      "This number’s SIM card changed in the last " + Math.round(sim.hours / 24) + " days, so no code was sent. Ask the organiser to confirm with you another way; they can then allow collection.",
      423,
    );
    requireThat(!(r.error && sim.strict), "The SIM check is unavailable right now. Try again shortly.", 503);
  }
  // Telegram's start parameter allows 64 characters: the payment id in base64url
  // and a short MAC, so a guessed parameter finds nothing.
  const telegramStart = (id) =>
    Buffer.from(id.slice(2), "hex").toString("base64url") + "_" + store.sign("telegram:" + id).slice(0, 16);
  function fromTelegramStart(text) {
    const m = /^([A-Za-z0-9_-]{43})_([0-9a-f]{16})$/.exec(text || "");
    if (!m) return null;
    const id = "0x" + Buffer.from(m[1], "base64url").toString("hex");
    if (id.length !== 66 || !equal(m[2], store.sign("telegram:" + id).slice(0, 16))) return null;
    return store.get(id) || null;
  }
  function grant(row, token) {
    requireThat(
      token && equal(row.grant, hash(token)) && clock() < row.grantUntil,
      "Verify your number again.",
      401,
    );
  }
  return {
    local,
    contract,
    chain,
    version,
    secretFor,
    // The salt of a payment's phone commitment, derived from its id: payout
    // proof gives it to the funding account only (server/siwq.mjs).
    phoneSaltFor,
    token: FEST,
    sponsored: !!live?.sponsored,
    demo: !local && !!config.demo,
    health: async () => ({
      ok: true,
      ...(live?.health ? await live.health() : {}),
      channels: ["sms", ...Object.keys(channels).filter((k) => channels[k])],
    }),
    list: async (owner) => {
      const rows = await Promise.all(store.list(owner).map(sync));
      const recipients = new Set(
        rows
          .filter((r) => r.state === "collected" && !r.demo)
          .map((r) => r.destination),
      );
      const returning = local
        ? [...recipients].filter((dest) =>
            store.db
              .prepare("SELECT 1 FROM transfers WHERE owner=? LIMIT 1")
              .get(dest),
          ).length
        : new Set(
            rows
              .filter((r) => r.evidence?.transfer && !r.demo)
              .map((r) => r.destination),
          ).size;
      return {
        rows: rows.map((r) => view(r, true)),
        balance: local ? spendable(owner) : null,
        returning,
      };
    },
    async create(owner, body, { texted = false } = {}) {
      requireThat(
        /^[a-f0-9-]{36}$/.test(body.requestKey || ""),
        "Missing payment request identifier.",
      );
      const prior = store.db
        .prepare(
          "SELECT id FROM invites WHERE owner=? AND json_extract(data,'$.requestKey')=?",
        )
        .get(owner, body.requestKey);
      if (prior) return view(store.get(prior.id), true);
      const demo = body.demo === true;
      requireThat(!demo || this.demo, "Demo payments are off.", 403);
      // A texted demo payment has a real number; a plain demo payment has none.
      const sample = demo && !texted;
      const data = paymentInput(body, sample);
      const seconds = Number(body.seconds);
      requireThat(
        [86400, 604800, ...(local ? [60] : []), ...(demo ? [2505600] : [])].includes(
          seconds,
        ),
        "Choose a listed collection period.",
      );
      const sender = local
        ? new Wallet("0x" + store.sign("organiser:" + owner)).address
        : address(body.sender);
      const salt = "0x" + secret(),
        id = claimId(sender, salt),
        t = clock();
      requireThat(
        !local || data.amount <= spendable(owner),
        "Insufficient rehearsal funds.",
        409,
      );
      // V5 takes fUSD, fBTC, fETH or native QOR, as a lump sum or a stream.
      const asset = version >= 5 && body.asset ? body.asset : FUSD;
      requireThat(assetOf(asset) && (version >= 5 || asset === FUSD), "Choose a listed asset.");
      const vestSeconds = version >= 5 ? Number(body.vestSeconds || 0) : 0;
      requireThat(VEST_CHOICES.includes(vestSeconds), "Choose a listed payout schedule.");
      const row = {
        ...data,
        cohort: local ? "rehearsal" : demo ? "demo" : config.cohort,
        demo: demo || undefined,
        texted: texted || undefined,
        requestKey: body.requestKey,
        phone: sample ? null : store.encrypt(data.phone),
        // The organiser's own copy of the number and note, sealed in their browser
        // with QoreSeal (ML-KEM-1024) to their key on QoreChain's registry. The
        // service cannot open it; once the payment closes it is the only full copy.
        sealed: sealedCopy(body.sealed),
        // An optional address for the invitation link only; codes never go by email.
        email: !demo && channels.email && emailAddress(body.email) ? store.encrypt(emailAddress(body.email)) : undefined,
        last4: sample ? "" : data.phone.slice(-4),
        id,
        owner,
        sender,
        salt,
        created: t,
        expiry: t + seconds,
        state: local ? "funded" : "draft",
        delivery: sample ? "code shown on the page" : "unsent",
        ...(version >= 5 ? { asset, vestSeconds, phoneCommit: phoneCommitFor(id, sample ? null : data.phone) } : {}),
      };
      store.save(row);
      if (local) await notify(row);
      return view(store.get(id), true);
    },
    // A visitor may send one demo payment of 1 test fUSD from a wallet of their
    // own. Asking again returns the same payment, so a reload can resume it.
    async send(visitor, body) {
      requireThat(this.demo && live.sponsored, "Demo sends are off.", 404);
      const owner = "visitor:" + visitor,
        sender = address(body.sender);
      return locked("send:" + visitor, async () => {
        const [prior] = store.list(owner);
        if (prior) {
          requireThat(
            prior.sender === sender,
            "Unlock the sender wallet you started with in this browser.",
            409,
          );
          return view(await sync(prior), true);
        }
        // Their own number gets the real invitation and code by SMS, from the
        // organiser's phone: one per visitor and DEMO_TEXTS (20) a day in all,
        // so the public page can't spend that SIM's airtime on anyone it likes.
        const phone = body.phone && String(body.phone).replace(/[ ()-]/g, "") !== "+2348000000000" ? body.phone : null;
        if (phone) {
          requireThat(live?.send, "Texting is off on this server. Leave the sample number.", 409);
          paymentInput({ phone, amount: "1", note: "" });
          requireThat(store.limit("demo-text:" + visitor, 1, 86400, clock()), "This browser has already had its texted demo payment today. Leave the sample number to see the code on the page.", 429);
          requireThat(store.limit("demo-text-all", config.demoTexts ?? 20, 86400, clock()), "Today’s texted demo payments are used up. Leave the sample number to see the code on the page.", 429);
        }
        return this.create(
          owner,
          {
            demo: true,
            amount: "1",
            note: String(body.note || "").slice(0, 80),
            seconds: 604800,
            requestKey: randomUUID(),
            sender,
            ...(phone ? { phone } : {}),
          },
          { texted: !!phone },
        );
      });
    },
    // Test QOR and 1 test fUSD for that sender wallet, once per visitor.
    async fundSender(visitor, destination) {
      requireThat(this.demo && live.sponsored, "Demo sends are off.", 404);
      return live.sponsor(senderId(visitor), address(destination));
    },
    async sent(visitor) {
      requireThat(this.demo, "Demo sends are off.", 404);
      const [row] = store.list("visitor:" + visitor);
      if (!row) return { row: null };
      let fresh = await sync(row);
      if (fresh.texted && fresh.state === "funded" && fresh.delivery === "unsent")
        fresh = await notify(fresh).catch(() => store.patch(fresh.id, { delivery: "SMS failed; open the invitation here" }));
      return { row: view(fresh, true) };
    },
    // Hands one funded demo payment to a visitor. A visitor keeps the same one
    // until it is collected, and an unused one is released after two hours.
    // How many pre-funded demo payments a new visitor could take now, from the
    // stored records, so the page offers "Only collect" only when one waits.
    pool() {
      return this.poolIds().length;
    },
    // The ids of the demo payments a new visitor could take now.
    poolIds() {
      if (!this.demo) return [];
      return store
        .list("organiser")
        .filter(
          (row) =>
            row.demo &&
            row.state === "funded" &&
            row.expiry > clock() + 3600 &&
            !row.bound &&
            clock() - (row.taken || 0) > 7200,
        )
        .map((row) => row.id);
    },
    // Keeps "Only collect" stocked across restarts. Demo payments funded by the
    // sponsor use numbered slots whose salt comes from the server's own key, so
    // after a restart (which empties the database) the server finds the ones
    // still waiting on Diana and offers them again. When fewer than two wait,
    // the sponsor funds three more in one hybrid-signed transaction.
    async refillPool({ keep = 2, add = 3, slots = 60 } = {}) {
      if (local || !this.demo || !live.fundDemo) return { pool: this.pool() };
      return locked("refill", async () => {
        const sender = live.sponsorAddress,
          fresh = [];
        let restored = 0;
        for (let i = 0; i < slots && fresh.length < add; i++) {
          const salt = "0x" + store.sign("demo-slot:" + sender + ":" + i),
            id = claimId(sender, salt);
          if (store.get(id)) continue;
          const p = await live.read(id);
          const row = {
            amount: p.state === "draft" ? 1000000 : p.amount,
            note: "Clainova demo",
            cohort: "demo",
            demo: true,
            requestKey: "slot:" + i,
            phone: null,
            last4: "",
            id,
            owner: "organiser",
            sender,
            salt,
            created: clock(),
            expiry: p.state === "draft" ? clock() + 2505600 : p.expiry,
            state: "draft",
            delivery: "code shown on the page",
            ...(version >= 4 ? { secretCommit: keccak256(secretFor(id)) } : {}),
            ...(version >= 5 ? { asset: FUSD, vestSeconds: 0, phoneCommit: phoneCommitFor(id, null) } : {}),
          };
          if (p.state === "funded" && p.expiry > clock() + 3600) {
            store.save(row);
            await sync(row);
            restored++;
          } else if (p.state === "draft") fresh.push(row);
        }
        let funded = 0;
        if (this.pool() < keep && fresh.length) {
          // Saved first, so a crash mid-funding is found again on Diana later.
          for (const row of fresh) store.save(row);
          const hash = await live.fundDemo(fresh);
          for (const row of fresh) {
            const synced = await sync(row);
            if (synced.state !== "funded") continue;
            funded++;
            const fact = await live.evidence?.(row, "funding", hash).catch(() => null);
            if (fact) store.patch(row.id, { evidence: { funding: fact } });
          }
        }
        return { pool: this.pool(), restored, funded };
      });
    },
    async take(visitor) {
      requireThat(this.demo, "Demo payments are off.", 404);
      return locked("demo", async () => {
        const free = (row) =>
          row.demo &&
          row.state === "funded" &&
          row.expiry > clock() + 3600;
        const rows = store.list("organiser").filter(free);
        requireThat(
          rows.length,
          "No test payment is waiting on this server. Use Send, then collect.",
          409,
        );
        const mineNow = rows.find((row) => row.takenBy === visitor);
        for (const row of [
          ...(mineNow ? [mineNow] : []),
          ...rows.filter(
            (row) => !row.bound && clock() - (row.taken || 0) > 7200,
          ),
        ]) {
          if (!free(await sync(row))) continue;
          store.patch(row.id, { taken: clock(), takenBy: visitor });
          return { link: linkFor(row.id) + fragment(row.id) };
        }
        requireThat(
          false,
          "Every test payment is in use right now. Unused ones are released after two hours.",
          409,
        );
      });
    },
    // The organiser confirmed with the recipient another way after a SIM-swap
    // refusal, and allows collection. Recorded, never silent.
    async allowSim(owner, id) {
      const row = mine(owner, id);
      requireThat(row.simCheck?.swapped === true, "Nothing to allow: no SIM change was found for this payment.", 409);
      return view(store.patch(row.id, { simAllowed: { at: clock() } }), true);
    },
    async deliver(owner, id) {
      const row = await sync(mine(owner, id));
      return view(await notify(row), true);
    },
    // After an assistant funded a payment: read its state from Diana, then text it.
    async deliverFunded(id) {
      const row = await sync(mine("organiser", id));
      requireThat(row.state === "funded", "Diana does not show this payment as funded yet.", 409);
      return view(await notify(row), true);
    },
    async refund(owner, id) {
      const row = await sync(mine(owner, id));
      if (!local) return view(row, true);
      requireThat(
        row.state === "funded" && row.expiry <= clock(),
        "Refund is available after expiry.",
        409,
      );
      return view(store.patch(id, { state: "refunded", ended: clock() }), true);
    },
    async open(link) {
      let row = await sync(fromLink(link));
      if (!row.opened && row.state === "funded")
        row = store.patch(row.id, { opened: clock() });
      const time = clock();
      return {
        ...view(row),
        ...(local || row.demo
          ? {}
          : {
              channels: {
                whatsapp: !!channels.whatsapp,
                telegram: channels.telegram ? channels.telegram.link(telegramStart(row.id)) : null,
              },
            }),
        verification: {
          requested: Boolean(row.nextCode),
          validFor: row.pin && row.attempts < 5
            ? Math.max(0, Math.min(row.pinUntil, row.expiry) - time)
            : 0,
          retryIn: Math.max(0, (row.nextCode || 0) - time),
        },
      };
    },
    async code(link, via = "sms") {
      const row = await sync(fromLink(link));
      requireThat(via !== "whatsapp" || channels.whatsapp, "WhatsApp delivery is off.", 404);
      const texts = !local && (!row.demo || row.texted);
      // A texted demo payment costs the organiser's SIM a message per code.
      requireThat(!row.texted || store.limit("demo-code:" + row.id, 2, 86400, clock()), "This demo payment has had its two texted codes. Send a new one from /try/send to try again.", 429);
      if (texts) await simGuard(row, store.decrypt(row.phone));
      const pin = issueCode(row);
      if (texts) {
        const phone = store.decrypt(row.phone);
        if (via === "whatsapp") await channels.whatsapp.send(phone, codeText(pin));
        else await live.send(phone, codeText(pin));
      }
      return local
        ? { localCode: pin }
        : row.demo && !row.texted
          ? { pageCode: pin }
          : { sent: true };
    },
    // Telegram bot webhook. The recipient opens the bot from the invitation and
    // shares their contact; Telegram vouches that the number is the account's
    // own. The code is sent only when it matches the invitation's number.
    async telegram(update) {
      const tg = channels.telegram;
      requireThat(tg, "Page unavailable.", 404);
      const m = update?.message,
        chat = m?.chat?.id;
      if (!chat || m.chat.type !== "private") return { ok: true };
      if (!store.limit("telegram:" + chat, 20, 3600, clock())) return { ok: true };
      const start = /^\/start (\S+)$/.exec(m.text || "");
      if (start) {
        const row = fromTelegramStart(start[1]);
        if (!row || row.demo || row.state !== "funded" || !row.phone || row.expiry <= clock()) {
          await tg.say(chat, "This invitation is not open for collection.");
          return { ok: true };
        }
        telegramChats.set(chat, { id: row.id, until: clock() + 900 });
        await tg.askContact(
          chat,
          "To get your Clainova code here, share the phone number this payment was sent to. Telegram confirms the number belongs to this account.",
        );
        return { ok: true };
      }
      if (m.contact) {
        const pending = telegramChats.get(chat);
        telegramChats.delete(chat);
        if (!pending || pending.until < clock()) {
          await tg.say(chat, "Open your invitation again and tap Get it on Telegram.");
          return { ok: true };
        }
        if (!m.from || m.contact.user_id !== m.from.id) {
          await tg.say(chat, "Share your own number with the button, not a saved contact.");
          return { ok: true };
        }
        const row = store.get(pending.id);
        const digits = (s) => String(s || "").replace(/\D/g, "");
        if (!row?.phone || digits(m.contact.phone_number) !== digits(store.decrypt(row.phone))) {
          await tg.say(chat, "That number does not match this invitation. No code was sent.");
          return { ok: true };
        }
        try {
          await simGuard(row, store.decrypt(row.phone));
          await tg.say(chat, codeText(issueCode(row)));
        } catch (e) {
          await tg.say(chat, e.status ? e.message : "Something went wrong. Try again shortly.");
        }
        return { ok: true };
      }
      await tg.say(chat, "Open your Clainova invitation and tap Get it on Telegram.");
      return { ok: true };
    },
    async verify(link, code) {
      const row = fromLink(link);
      active(row);
      requireThat(
        row.pin && clock() < row.pinUntil && row.attempts < 5,
        "Request a new verification code.",
        409,
      );
      store.patch(row.id, { attempts: row.attempts + 1 });
      requireThat(
        /^\d{6}$/.test(code) && equal(row.pin, store.sign(row.id + ":" + code)),
        "That code is incorrect.",
      );
      const token = secret();
      store.patch(row.id, {
        pin: null,
        grant: hash(token),
        grantUntil: clock() + 900,
        verified: row.verified || clock(),
      });
      return { token };
    },
    async observe(link, token, dest) {
      const row = fromLink(link);
      active(row);
      grant(row, token);
      const wallet = address(dest);
      if (local) return { status: "rehearsal" };
      if (row.observed?.wallet === wallet) return row.observed;
      const observed = { wallet, status: await live.observeWallet(wallet) };
      store.patch(row.id, { observed });
      return observed;
    },
    async evidence(row, kind, hash) {
      requireThat(!local, "On-chain receipts are available on Diana.", 409);
      const fact = await live.evidence(row, kind, hash);
      const current = store.get(row.id);
      store.patch(row.id, { evidence: { ...current.evidence, [kind]: fact } });
      return fact;
    },
    async recipientEvidence(link, kind, hash) {
      requireThat(
        ["transfer", "collection"].includes(kind),
        "Unknown receipt type.",
      );
      let row = await sync(fromLink(link));
      // A spend is checked against its collection receipt, so find that first.
      if (kind === "transfer" && !local && !row.evidence?.collection) {
        await recover(row, true);
        row = store.get(row.id);
      }
      return this.evidence(row, kind, hash);
    },
    // A sealed note after collection, from either side. Only the envelope is
    // stored: it is ML-KEM-1024 ciphertext for keys this service never holds.
    addNote(row, from, envelope) {
      requireThat(!local, "Sealed notes need Diana's key registry.", 409);
      requireThat(row.state === "collected", "Notes open once the payment is collected.", 409);
      requireThat(
        typeof envelope === "string" &&
          envelope.length <= 6000 &&
          /^qoreseal:[A-Za-z0-9_-]+$/.test(envelope),
        "Invalid sealed note.",
      );
      const notes = row.notes || [];
      requireThat(
        notes.filter((n) => n.from === from).length < 5,
        "Five notes each per payment.",
        429,
      );
      store.patch(row.id, { notes: [...notes, { from, envelope, at: clock() }] });
      return { notes: store.get(row.id).notes };
    },
    async recipientNote(link, envelope) {
      return this.addNote(await sync(fromLink(link)), "recipient", envelope);
    },
    async operatorNote(owner, id, envelope) {
      return this.addNote(await sync(mine(owner, id)), "organiser", envelope);
    },
    async operatorEvidence(owner, id, kind, hash) {
      requireThat(
        ["refund", "funding"].includes(kind),
        "Unknown receipt type.",
      );
      return this.evidence(await sync(mine(owner, id)), kind, hash);
    },
    async sponsor(link, token, dest) {
      const row = await sync(fromLink(link));
      active(row);
      grant(row, token);
      requireThat(live?.sponsored, "Use the festival faucet.", 409);
      return live.sponsor(row.id, address(dest));
    },
    async attest(link, token, dest) {
      const row = await sync(fromLink(link));
      active(row);
      grant(row, token);
      const destination = address(dest);
      requireThat(
        !row.bound || row.bound === destination,
        "This invitation is already bound to another wallet.",
        409,
      );
      const deadline = Math.min(clock() + 300, row.expiry);
      const payload = message(chain, contract, row.id, destination, deadline, version, row.phoneCommit);
      store.patch(row.id, { bound: destination });
      const phone = version >= 5 ? { phoneCommit: row.phoneCommit } : {};
      const signature = await authority.attest({ id: row.id, destination, deadline, payload, ...phone });
      // Two verifier keys in two processes (Rust and Node): both sign, in the
      // escrow's key order, and a claim needs both.
      const signatures = [signature, ...(authority.cosigner ? [await authority.cosigner.attest({ id: row.id, destination, deadline, payload, ...phone })] : [])];
      return { payload, signature, signatures, deadline, version };
    },
    async settle(link, body) {
      const row = await sync(fromLink(link));
      if (!local) return view(row);
      active(row);
      grant(row, body.token);
      requireThat(
        Number.isSafeInteger(body.deadline) &&
          body.deadline <= row.expiry &&
          body.deadline > clock(),
        "Attestation expired.",
      );
      const payload = message(
        chain,
        contract,
        row.id,
        row.bound,
        body.deadline,
      );
      requireThat(
        authority.verify(payload, body.signature) &&
          verifyMessage(getBytes(payload), body.proof) === row.bound,
        "Wallet approval failed.",
      );
      return view(
        store.patch(row.id, {
          state: "collected",
          destination: row.bound,
          ended: clock(),
          grant: null,
        }),
      );
    },
    localBalance(wallet) {
      const dest = address(wallet);
      const amounts = store.db
        .prepare(
          "SELECT coalesce(sum(json_extract(data,'$.amount')),0) AS n FROM invites WHERE json_extract(data,'$.state')='collected' AND json_extract(data,'$.destination')=?",
        )
        .get(dest).n;
      const transferred = store.db
        .prepare(
          "SELECT coalesce(sum(CASE WHEN destination=? THEN amount ELSE 0 END),0)-coalesce(sum(CASE WHEN owner=? THEN amount ELSE 0 END),0) AS n FROM transfers",
        )
        .get(dest, dest).n;
      return amounts + transferred;
    },
    transfer(body) {
      requireThat(local, "Use your testnet wallet.", 409);
      const dest = address(body.to),
        from = address(body.from);
      requireThat(
        from !== dest &&
          Number.isSafeInteger(body.amount) &&
          body.amount > 0 &&
          body.amount <= this.localBalance(from),
        "Check the amount and destination.",
      );
      requireThat(
        Number.isSafeInteger(body.time) &&
          Math.abs(clock() - body.time) < 120 &&
          /^[a-f0-9]{32}$/.test(body.nonce),
        "Transfer request expired.",
      );
      requireThat(
        verifyMessage(
          [
            "Clainova rehearsal transfer",
            from,
            dest,
            body.amount,
            body.time,
            body.nonce,
          ].join("|"),
          body.proof,
        ) === from,
        "Wallet approval failed.",
      );
      requireThat(
        store.limit("transfer:" + from + body.nonce, 1, 300, clock()),
        "Transfer already used.",
        409,
      );
      store.db
        .prepare("INSERT INTO transfers VALUES(?,?,?,?)")
        .run(from, body.amount, dest, clock());
      return { balance: this.localBalance(from) };
    },
  };
}
