import { nativeRequest } from "./native.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import zlib from "node:zlib";
import { openStore } from "./store.mjs";
import { authority, liveAdapters, remoteAuthority } from "./network.mjs";
import { spawn } from "node:child_process";
import { smsChannel } from "./sms.mjs";
import { whatsappChannel, emailChannel, telegramChannel } from "./channels.mjs";
import { createBait } from "./bait.mjs";
import { createProbes } from "./probe.mjs";
import { createWatch, DEPLOYED_AT } from "./watch.mjs";
import { createPayoutProof } from "./payout.mjs";
import { createSiwq } from "./siwq.mjs";
import { simSwapFrom } from "./simswap.mjs";
import { createAssistants } from "./assistants.mjs";
import { Contract, ZeroAddress, keccak256 } from "ethers";
import { evmAddress, qorAddress } from "../web/native.js";
import { ASSETS } from "../web/escrow5.js";
import { service, equal } from "./service.mjs";
import { secret, now, requireThat } from "./common.mjs";

const env = process.env,
  mode = env.MODE || "rehearsal",
  local = mode === "rehearsal";
if (!["rehearsal", "testnet"].includes(mode))
  throw Error("MODE must be rehearsal or testnet.");
const port = Number(env.PORT || 4173);
const upSince = new Date().toISOString();
// Render names the service's public address itself.
if (!env.PUBLIC_ORIGIN && env.RENDER_EXTERNAL_URL)
  env.PUBLIC_ORIGIN = env.RENDER_EXTERNAL_URL;
if (!local) {
  // Names every missing setting at once, and never prints a value.
  const wrong = [
    [/^https:\/\/[^/]+\/?$/.test(env.PUBLIC_ORIGIN || ""), "PUBLIC_ORIGIN (https origin)"],
    [/^[0-9a-f]{64}$/i.test(env.DATA_KEY || ""), "DATA_KEY (64 hex characters)"],
    [/^[0-9a-f]{64}$/i.test(env.VERIFIER_SEED || ""), "VERIFIER_SEED (64 hex characters)"],
    [(env.OPERATOR_PASSWORD || "").length >= 16, "OPERATOR_PASSWORD (16 or more characters)"],
    [/^0x[0-9a-f]{40}$/i.test(env.ESCROW_ADDRESS || ""), "ESCROW_ADDRESS"],
    [!env.SPONSOR_PRIVATE_KEY, "SPONSOR_PRIVATE_KEY is no longer used, set SPONSOR_MNEMONIC"],
  ].flatMap(([ok, name]) => (ok ? [] : [name]));
  if (wrong.length)
    throw Error("Check the testnet configuration: " + wrong.join("; ") + ".");
}
const origin = local
  ? "http://127.0.0.1:" + port
  : new URL(env.PUBLIC_ORIGIN).origin;
const folder = path.join(env.DATA_DIR || ".data", mode);
fs.mkdirSync(folder, { recursive: true });
function key(name) {
  if (!local) return Buffer.from(env[name], "hex");
  const file = path.join(folder, name);
  if (!fs.existsSync(file))
    fs.writeFileSync(file, randomBytes(32), { mode: 0o600, flag: "wx" });
  return fs.readFileSync(file);
}
const store = openStore(path.join(folder, "payments.sqlite"), key("DATA_KEY"));
// The verifier key lives in its own process when the Rust signer is present
// (the Docker image builds it): rust/verifier gets the seed, the web server
// keeps only a random token and the public key, and the seed leaves this
// process's environment. Without the binary (local runs, tests) the key stays
// in-process, and /api/health says which.
async function separateVerifier() {
  const bin = env.VERIFIER_BIN || "/app/bin/clainova-verifier";
  if (local || env.VERIFIER_IN_PROCESS === "on" || !fs.existsSync(bin)) return null;
  const token = randomBytes(32).toString("hex");
  const listen = "127.0.0.1:" + (env.VERIFIER_PORT || "8790");
  const child = spawn(bin, [], {
    env: { VERIFIER_SEED: env.VERIFIER_SEED, VERIFIER_TOKEN: token, ESCROW_ADDRESS: env.ESCROW_ADDRESS, CHAIN_ID: "9800", VERIFIER_LISTEN: listen, ...(env.SYSTEMROOT ? { SYSTEMROOT: env.SYSTEMROOT } : {}) },
    stdio: ["ignore", "inherit", "inherit"],
  });
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null) break;
    try {
      const remote = await remoteAuthority("http://" + listen, token, env.ESCROW_ADDRESS, 9800);
      // If the signer ever stops, restart the whole service rather than sign here.
      child.on("exit", (code) => {
        console.error("The verifier process stopped (" + code + "); restarting the service.");
        process.exit(1);
      });
      delete env.VERIFIER_SEED;
      return remote;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  child.kill();
  console.warn("The Rust verifier did not start; signing in-process.");
  return null;
}
const signer = (await separateVerifier()) || authority(key("VERIFIER_SEED"));
// The second verifier key, for an escrow that needs two signatures (V5 on
// Diana). Best on its own host (cosigner/server.mjs, COSIGNER_URL): it checks
// every request on Diana before signing. Otherwise this Node process holds it.
if (env.COSIGNER_URL) {
  // A free host sleeps when idle and takes up to a minute to wake: wait for it.
  const url = env.COSIGNER_URL.replace(/\/$/, "");
  for (let i = 1; !signer.cosigner; i++)
    signer.cosigner = await remoteAuthority(url, env.COSIGNER_TOKEN, env.ESCROW_ADDRESS, 9800, "separate host (" + new URL(url).host + ")", 75000).catch((err) => {
      if (i >= 3) throw err;
      return null;
    });
  delete env.VERIFIER_SEED_2;
} else if (env.VERIFIER_SEED_2) {
  signer.cosigner = authority(key("VERIFIER_SEED_2"));
  delete env.VERIFIER_SEED_2;
}
console.log("Verifier key: " + (signer.where || "in-process") + ".");
const live = local ? null : await liveAdapters(env, signer, store, smsChannel(env, folder));
// Optional delivery channels; each needs its own token in the environment.
const channels = local ? {} : { whatsapp: whatsappChannel(env), email: emailChannel(env), telegram: telegramChannel(env) };
channels.telegram
  ?.register(origin + "/api/telegram")
  .then(() => console.log("Telegram webhook registered."))
  .catch((e) => console.warn("Telegram webhook not registered: " + e.message));
// The SIM-swap check before a code is sent, when a provider is configured.
const simSwap = local ? null : simSwapFrom(env);
if (simSwap) console.log("SIM-swap check: " + simSwap.name + ", " + simSwap.hours + " hours" + (simSwap.strict ? ", strict" : "") + ".");
const app = service({
  store,
  authority: signer,
  live,
  config: {
    origin,
    demo: env.DEMO_PAYMENTS === "on",
    // Demo payments a visitor may have texted to their own number, per day in all.
    demoTexts: Math.max(0, Number(env.DEMO_TEXTS ?? 20) || 0),
    organiser: (env.ORGANISER_NAME || "").trim().slice(0, 40),
    cohort: env.COHORT === "field" ? "field" : "team",
    contract: local ? undefined : env.ESCROW_ADDRESS,
    channels,
    simSwap,
  },
});
// Public bait wallets for /try/steal, attacked every hour on the live network.
const bait = !local && app.demo ? createBait(env.ATTACK_LOG_URL ? { logUrl: env.ATTACK_LOG_URL } : {}) : null;
// Read-only attacks on the escrow's own checks, using a published wallet that
// has a proven ML-DSA-87 key.
const probes =
  bait && live
    ? createProbes({
        escrow: live.escrow,
        signer,
        waiting: () => app.poolIds(),
        // On V4 the attacker must also sign the claim with a registered key, so
        // the sponsor (whose key the server holds) plays that wallet.
        ...(app.version >= 4 && live.sponsorSign
          ? { version: app.version, keyedWallet: live.sponsorAddress, sign: live.sponsorSign, secretFor: app.secretFor }
          : { keyedWallet: JSON.parse(fs.readFileSync("server/bait-wallets.json", "utf8")).wallets[0].address }),
      })
    : null;
bait?.start();
// Assistant keys: payouts from the organiser's wallet within a daily cap on QoreChain.
const assistants =
  !local && live?.relay
    ? createAssistants({
        store,
        app,
        live,
        evmAddress,
        budget: (account) =>
          new Contract(app.token, ["function allowance(address,address) view returns (uint256)"], live.rpc).allowance(evmAddress(account), app.contract),
      })
    : null;
// Watchtower: every hour, check on Diana that the escrow holds every open payment.
const deployedAt = live && DEPLOYED_AT[String(env.ESCROW_ADDRESS || "").toLowerCase()];
const watch = deployedAt ? createWatch({ escrow: live.escrow, rpc: live.rpc, fromBlock: deployedAt }) : null;
// The second key's host sleeps on Render's free plan like this one. The site
// keeps itself awake (end of this file); the cosigner is woken as soon as
// someone opens an invitation, so it is up by the time they type their code.
let cosignerWoken = 0;
function wakeCosigner() {
  if (!env.COSIGNER_URL || Date.now() - cosignerWoken < 300000) return;
  cosignerWoken = Date.now();
  fetch(env.COSIGNER_URL.replace(/\/$/, "") + "/health", { signal: AbortSignal.timeout(90000) }).catch(() => {});
}
// /judges reads two outside files; keep each for ten minutes.
const fetched = new Map();
async function outside(url) {
  const hit = fetched.get(url);
  if (hit && Date.now() - hit.at < 600000) return hit.value;
  const value = await fetch(url, { signal: AbortSignal.timeout(10000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => hit?.value ?? null);
  fetched.set(url, { at: Date.now(), value });
  return value;
}
async function judgeFacts() {
  const [reverify, cosigner] = await Promise.all([
    outside("https://raw.githubusercontent.com/darkfallX/Clainova/main/submission/reverify.json"),
    env.COSIGNER_URL ? outside(env.COSIGNER_URL.replace(/\/$/, "") + "/log") : null,
  ]);
  return {
    reverify: reverify && { at: reverify.at, passed: reverify.passed, failed: reverify.failed, transactions: reverify.transactions, sections: reverify.sections },
    cosigner: cosigner && { since: cosigner.since, attestations: cosigner.attestations?.length ?? 0 },
  };
}
// Payout proof: each organiser's payments as Diana records them (V5 phone commitments).
const payout = deployedAt && app.version >= 5 ? createPayoutProof({ escrow: env.ESCROW_ADDRESS, rpc: live.rpc, fromBlock: deployedAt }) : null;
// Sign In With QoreChain: how a funding account reaches its own phone salts.
const siwq = payout ? createSiwq({ rpc: live.rpc, store }) : null;
if (watch) {
  const look = () =>
    watch
      .run()
      .then((r) => console.log("Watch", JSON.stringify(r)))
      .catch((err) => console.log("Watch failed:", err.message));
  setTimeout(look, 60000).unref?.();
  setInterval(look, 3600 * 1000).unref?.();
}
// Keep "Only collect" stocked: refill shortly after start (a restart empties
// the database), every hour, and whenever a visitor leaves fewer than two.
const refill = () =>
  app
    .refillPool()
    .then((r) => console.log("Demo pool", JSON.stringify(r)))
    .catch((err) => console.log("Demo pool refill failed:", err.message));
if (!local && app.demo && live?.fundDemo) {
  setTimeout(refill, 20000).unref?.();
  setInterval(refill, 3600 * 1000).unref?.();
}
const staticFiles = {
  "/pocket-fold.webp": ["pocket-fold.webp", "image/webp"],
  "/styles.css": ["styles.css", "text/css"],
  "/app.js": ["app.js", "application/javascript"],
  "/keystore-worker.js": ["keystore-worker.js", "application/javascript"],
  "/outfit.woff2": ["outfit.woff2", "font/woff2"],
  // Installable app: manifest, icons and the service worker (scope: the whole site).
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/sw.js": ["sw.js", "application/javascript"],
  "/icon-192.png": ["icon-192.png", "image/png"],
  "/icon-512.png": ["icon-512.png", "image/png"],
  // ML-DSA-87 verification in WebAssembly, built from rust/verify-wasm.
  "/mldsa87-verify.wasm": ["mldsa87-verify.wasm", "application/wasm"],
};
// Behind a Cloudflare tunnel every request reaches the loopback socket, so
// per-visitor limits would collapse into one bucket. Trust Cloudflare's
// client header only when explicitly enabled and the socket is loopback.
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
// On a host, "fly" trusts Fly's own header, and "forwarded" uses the entry the
// nearest proxy appended, because earlier entries can be written by the visitor.
// "render" trusts Cloudflare's client header, which Render's edge sets on every
// request to an onrender.com address; the service itself is not reachable directly.
// Each outcome is logged once, never with the address, so a host's logs show
// whether its proxy sends the header.
let missingProxyHeader = false,
  seenProxyHeader = false;
function clientAddress(req) {
  const socket = req.socket.remoteAddress || "";
  const header = {
    cloudflare: loopback.has(socket) && req.headers["cf-connecting-ip"],
    fly: req.headers["fly-client-ip"],
    forwarded: req.headers["x-forwarded-for"]?.split(",").pop().trim(),
    render: req.headers["cf-connecting-ip"],
  }[env.TRUST_PROXY];
  if (env.TRUST_PROXY && !header && !missingProxyHeader) {
    missingProxyHeader = true;
    console.warn("TRUST_PROXY=" + env.TRUST_PROXY + " but a request had no client header; its limits use the socket address.");
  } else if (env.TRUST_PROXY && header && !seenProxyHeader) {
    seenProxyHeader = true;
    console.log("TRUST_PROXY=" + env.TRUST_PROXY + ": client header found.");
  }
  return typeof header === "string" && header && header.length <= 64
    ? header
    : socket;
}
// Static files are compressed once per build and revalidated by ETag, which
// keeps a phone on mobile data from re-downloading the 0.5 MB bundle.
const packed = new Map();
function staticBody(file) {
  const full = path.join("dist", file);
  const stamp = fs.statSync(full).mtimeMs;
  let entry = packed.get(file);
  if (!entry || entry.stamp !== stamp) {
    const raw = fs.readFileSync(full);
    const compressible = !/\.(webp|woff2)$/.test(file);
    entry = {
      stamp,
      raw,
      etag: '"' + createHash("sha256").update(raw).digest("base64url").slice(0, 22) + '"',
      br: compressible ? zlib.brotliCompressSync(raw) : null,
      gzip: compressible ? zlib.gzipSync(raw, { level: 9 }) : null,
    };
    packed.set(file, entry);
  }
  return entry;
}
function sendStatic(req, res, file, cacheable, hashed) {
  const entry = staticBody(file);
  res.setHeader("Vary", "Accept-Encoding");
  if (cacheable) {
    res.setHeader(
      "Cache-Control",
      hashed ? "public, max-age=31536000, immutable" : "no-cache",
    );
    res.setHeader("ETag", entry.etag);
    // Cloudflare weakens ETags (W/"…") when it re-encodes, so compare the tag itself.
    const tags = String(req.headers["if-none-match"] || "")
      .split(",")
      .map((t) => t.trim().replace(/^W\//, ""));
    if (tags.includes(entry.etag)) {
      res.writeHead(304).end();
      return;
    }
  }
  const accepts = String(req.headers["accept-encoding"] || "");
  const encoding = entry.br && /\bbr\b/.test(accepts)
    ? "br"
    : entry.gzip && /\bgzip\b/.test(accepts)
      ? "gzip"
      : null;
  if (encoding) res.setHeader("Content-Encoding", encoding);
  res.end(encoding ? entry[encoding] : entry.raw);
}
function cookie(response, name, value, maxAge) {
  response.setHeader(
    "Set-Cookie",
    name +
      "=" +
      value +
      "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
      maxAge +
      (local ? "" : "; Secure"),
  );
}
async function handle(req, res) {
  // Uptime monitors check with HEAD. Answer it like GET; Node sends no body.
  if (req.method === "HEAD") req.method = "GET";
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self' https://evm-testnet.qore.host https://api-testnet.qore.host wss://rpc-testnet.qore.host; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  const pathname = new URL(req.url, origin).pathname;
  // Rehearsal cookies and origin checks are bound to 127.0.0.1. Send a
  // visitor who typed "localhost" to the same page there.
  if (local && req.method === "GET" && req.headers.host === "localhost:" + port) {
    res.writeHead(302, { Location: origin + pathname }).end();
    return;
  }
  if (local)
    requireThat(
      req.headers.host === new URL(origin).host,
      "Use the local address printed at startup.",
      403,
    );
  if (req.method === "GET" && !pathname.startsWith("/api/")) {
    if (pathname === "/robots.txt" || pathname === "/sitemap.xml") {
      const sitemap = pathname.endsWith("xml");
      res.setHeader("Content-Type", sitemap ? "application/xml" : "text/plain");
      res.end(
        sitemap
          ? '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' +
              origin +
              "/</loc></url></urlset>"
          : "User-agent: *\nDisallow: /c/\nDisallow: /api/\nDisallow: /ledger\nSitemap: " +
              origin +
              "/sitemap.xml",
      );
      return;
    }
    if (pathname === "/favicon.ico") {
      res.writeHead(204).end();
      return;
    }
    const page =
      ["/", "/try", "/try/send", "/try/steal", "/judges", "/pilot", "/ledger", "/assist", "/privacy", "/terms"].includes(pathname) ||
      /^\/c\/[\da-f]{64}\.[\da-f]{64}$/.test(pathname) ||
      /^\/proof\/0x[0-9a-fA-F]{40}$/.test(pathname);
    // Split bundles have hashed names that change with every build.
    const chunk =
      /^\/(wallet|chunk|proof|mobile|assistant|lib|payout|native)-[A-Z0-9]{8}\.js$/.test(pathname) &&
      fs.existsSync(path.join("dist", pathname));
    requireThat(
      page || chunk || Object.hasOwn(staticFiles, pathname),
      "Page unavailable.",
      404,
    );
    if (pathname !== "/" || local)
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    const [file, type] = page
      ? ["index.html", "text/html"]
      : chunk
        ? [pathname.slice(1), "application/javascript"]
        : staticFiles[pathname];
    res.setHeader("Content-Type", type);
    // Pages keep no-store (private invitation paths); assets may revalidate.
    sendStatic(req, res, file, !page, chunk);
    return;
  }
  const cookies = Object.fromEntries(
    (req.headers.cookie || "").split(";").map((x) => x.trim().split("=")),
  );
  let owner;
  if (local) {
    let sid = cookies.rehearsal;
    if (!/^[0-9a-f]{64}$/.test(sid || "")) {
      sid = secret();
      cookie(res, "rehearsal", sid, 604800);
    }
    owner = store.sign("session:" + sid);
  } else {
    const [until, sig] = (cookies.organiser || "").split(".");
    if (Number(until) > now() && equal(sig, store.sign("operator:" + until)))
      owner = "organiser";
  }
  // A browser trying the public demo, known only by a random signed cookie. The
  // signature stops anyone inventing visitors to get past the address limit.
  function visitor() {
    let [id, sig] = (cookies.visitor || "").split(".");
    if (!id || !equal(sig, store.sign("visitor-cookie:" + id))) {
      requireThat(
        // Phones on one carrier and people in one room share an address, so this
        // stays loose. The daily grant allowances bound the cost.
        store.limit("try:" + store.sign(clientAddress(req)), 40, 86400, now()),
        "This network has used its test payments for today.",
        429,
      );
      id = secret();
      cookie(res, "visitor", id + "." + store.sign("visitor-cookie:" + id), 2592000);
    }
    return store.sign("visitor:" + id);
  }
  // Telegram's webhook carries its own secret header instead of our origin.
  if (req.method === "POST" && pathname === "/api/telegram") {
    const tg = channels.telegram;
    requireThat(tg && equal(String(req.headers["x-telegram-bot-api-secret-token"] || ""), tg.secret), "Page unavailable.", 404);
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      requireThat(size <= 20000, "Request too large.", 413);
      chunks.push(chunk);
    }
    let update = null;
    try {
      update = JSON.parse(Buffer.concat(chunks).toString());
    } catch {}
    // Always answer 200 so Telegram does not resend; the bot replies in chat.
    await app.telegram(update).catch((e) => console.warn("Telegram update failed: " + e.message));
    res.setHeader("Content-Type", "application/json");
    res.end('{"ok":true}');
    return;
  }
  let b = {};
  if (req.method === "POST") {
    requireThat(
      req.headers.origin === origin &&
        req.headers["content-type"]?.startsWith("application/json"),
      "Request origin or format is invalid.",
      403,
    );
    requireThat(
      store.limit(
        "ip:" + store.sign(clientAddress(req)),
        150,
        60,
        now(),
      ),
      "Too many requests. Try again shortly.",
      429,
    );
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      // A key rotation carries two ML-DSA-87 keys and three signatures (about 26 KB).
      requireThat(size <= 34000, "Request too large.", 413);
      chunks.push(chunk);
    }
    try {
      b = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      requireThat(false, "Enter valid request data.");
    }
    requireThat(
      b && !Array.isArray(b) && typeof b === "object",
      "Invalid request data.",
    );
  }
  const parts = pathname.split("/").filter(Boolean),
    route = req.method + " /" + parts.slice(0, 2).join("/"),
    action = parts[3];
  let data;
  if (route === "GET /api/config")
    data = {
      mode,
      session: !!owner,
      chain: app.chain,
      contract: app.contract,
      version: app.version,
      token: app.token,
      sponsored: app.sponsored,
      demo: app.demo,
      demoSend: app.demo && app.sponsored,
      email: !!channels.email,
      // A Pocket's recovery key: the Clainova verifier, after a fresh phone check.
      recoveryKeyHash: local ? undefined : keccak256(signer.publicKey),
      demoPool: app.pool(),
      payoutProof: !!payout,
      secondVerifier: signer.cosigner?.where,
      cosignerLog: env.COSIGNER_URL ? env.COSIGNER_URL.replace(/\/$/, "") + "/log" : undefined,
      signedIn: siwq?.who(cookies.siwq) || null,
    };
  else if (route === "POST /api/try") {
    requireThat(app.demo, "Page unavailable.", 404);
    const who = visitor();
    if (parts.length === 2) {
      data = await app.take(who);
      if (!local && live?.fundDemo && app.pool() < 2) refill();
    }
    else if (parts[2] === "sent") data = await app.sent(who);
    else if (parts[2] === "fund") data = await app.fundSender(who, b.destination);
    else if (parts[2] === "send") data = await app.send(who, b);
    else if (parts[2] === "evidence")
      data = await app.operatorEvidence("visitor:" + who, b.id, "funding", b.hash);
    else if (parts[2] === "note")
      data = await app.operatorNote("visitor:" + who, b.id, b.envelope);
  } else if (route === "GET /api/pilot") {
    // The outside test's record, rebuilt from Diana by scripts/pilot-report.mjs.
    requireThat(fs.existsSync("submission/pilot.json"), "No record yet.", 404);
    data = JSON.parse(fs.readFileSync("submission/pilot.json", "utf8"));
  } else if (route === "GET /api/health") data = { ...(await app.health()), upSince, verifier: signer.where, ...(simSwap ? { simSwap: simSwap.name } : {}), ...(signer.cosigner ? { secondVerifier: signer.cosigner.where || "in-process" } : {}) };
  else if (route === "POST /api/assistants") {
    requireThat(owner, "Sign in as organiser.", 401);
    requireThat(assistants, "Assistants need the Diana sponsor.", 409);
    data = await assistants.pass(b);
  } else if (req.method === "POST" && parts[1] === "assist" && assistants) {
    if (parts[2] === "status") data = await assistants.status(b);
    else if (parts[2] === "payments") data = await assistants.create(b);
    else if (parts[2] === "fund") data = await assistants.fund(b);
  } else if (route === "GET /api/watch") {
    requireThat(watch, "Page unavailable.", 404);
    if (!watch.report().checks.length) await watch.run();
    data = watch.report();
  } else if (route === "GET /api/siwq") {
    requireThat(siwq, "Page unavailable.", 404);
    requireThat(store.limit("siwq:" + store.sign(clientAddress(req)), 60, 3600, now()), "Too many sign-ins. Try again in a while.", 429);
    data = siwq.challenge(new URL(origin).host);
  } else if (route === "POST /api/siwq" && parts[2] === "out") {
    cookie(res, "siwq", "", 0);
    data = { signedIn: null };
  } else if (route === "POST /api/siwq") {
    requireThat(siwq, "Page unavailable.", 404);
    const who = await siwq.verify(b, new URL(origin).host).catch((err) => requireThat(false, err.message, err.status || 401));
    cookie(res, "siwq", siwq.token(who), 3600);
    data = { signedIn: who.address, account: who.account, until: who.until };
  } else if (route === "GET /api/proof" && parts[3] === "salts") {
    requireThat(payout, "Page unavailable.", 404);
    const page = /^0x[0-9a-fA-F]{40}$/.test(parts[2] || "") ? parts[2].toLowerCase() : null;
    requireThat(page && siwq.who(cookies.siwq)?.toLowerCase() === page, "Sign in with QoreChain as the account that funded these payments.", 401);
    const { payments } = await payout.ledger(parts[2]);
    data = { salts: Object.fromEntries(payments.map((p) => [p.id, app.phoneSaltFor(p.id)])) };
  } else if (route === "GET /api/proof") {
    requireThat(payout, "Page unavailable.", 404);
    requireThat(/^0x[0-9a-fA-F]{40}$/.test(parts[2] || ""), "Give a 0x address.");
    requireThat(store.limit("proof:" + store.sign(clientAddress(req)), 120, 3600, now()), "Too many requests. Try again in a while.", 429);
    data = await payout.ledger(parts[2]);
  } else if (route === "GET /api/stats") {
    // Onboarding numbers for the whole escrow, from the chain-only index.
    requireThat(payout, "Page unavailable.", 404);
    requireThat(store.limit("stats:" + store.sign(clientAddress(req)), 120, 3600, now()), "Too many requests. Try again in a while.", 429);
    data = await payout.stats();
  } else if (route === "GET /api/judges") {
    // For /judges: the latest full re-check (committed to the repository) and
    // the second verifier's public log, fetched here so the page's connection
    // policy stays limited to this site and Diana.
    data = await judgeFacts();
  } else if (route === "GET /api/bait") {
    requireThat(bait, "Page unavailable.", 404);
    data = await bait.view();
  } else if (route === "POST /api/bait" && parts[2] === "probe") {
    requireThat(probes, "Page unavailable.", 404);
    requireThat(
      store.limit("probe", 1, 3, now()) &&
        store.limit("probe:" + store.sign(clientAddress(req)), 30, 86400, now()),
      "An attack just ran. Try again in a few seconds.",
      429,
    );
    data = await probes.run(String(b.kind || ""));
  } else if (route === "POST /api/bait") {
    requireThat(bait, "Page unavailable.", 404);
    // One attack round every two minutes for everyone, so the button can't be
    // used to flood Diana with refused transactions.
    requireThat(
      store.limit("bait", 1, 120, now()) &&
        store.limit("bait:" + store.sign(clientAddress(req)), 10, 86400, now()),
      "An attack round just ran. Try again in two minutes.",
      429,
    );
    await bait.round();
    data = await bait.view();
  }
  else if (route === "POST /api/login") {
    requireThat(
      !local && store.limit("login:" + store.sign(clientAddress(req)), 8, 600, now()),
      "Sign-in temporarily unavailable.",
      429,
    );
    requireThat(
      equal(b.password, env.OPERATOR_PASSWORD),
      "Incorrect password.",
      401,
    );
    const t = now() + 14400;
    cookie(res, "organiser", t + "." + store.sign("operator:" + t), 14400);
    data = { ok: true };
  } else if (!local && parts[1] === "native") {
    data = await nativeRequest(parts[2], parts[3], b, req.method, {
      escrow: app.contract,
      token: app.token,
      // V5 also takes fBTC, fETH and native QOR sent to the escrow's account.
      ...(app.version >= 5
        ? { assets: Object.keys(ASSETS).filter((a) => a !== ZeroAddress && a !== app.token), escrowAccount: qorAddress(app.contract) }
        : {}),
    });
  } else if (parts[1] === "payments") {
    requireThat(owner, "Sign in as organiser.", 401);
    if (req.method === "GET" && parts.length === 2)
      data = await app.list(owner);
    else if (req.method === "POST" && parts.length === 2)
      data = await app.create(owner, b);
    else if (req.method === "POST" && action === "deliver")
      data = await app.deliver(owner, parts[2]);
    else if (req.method === "POST" && action === "evidence")
      data = await app.operatorEvidence(owner, parts[2], b.kind, b.hash);
    else if (req.method === "POST" && action === "refund")
      data = await app.refund(owner, parts[2]);
    else if (req.method === "POST" && action === "allow-sim")
      data = await app.allowSim(owner, parts[2]);
    else if (req.method === "POST" && action === "note")
      data = await app.operatorNote(owner, parts[2], b.envelope);
  } else if (parts[1] === "invite") {
    const link = parts[2];
    wakeCosigner();
    if (req.method === "GET" && !action) data = await app.open(link);
    if (req.method === "POST") {
      if (action === "code") data = await app.code(link, b.via === "whatsapp" ? "whatsapp" : "sms");
      if (action === "verify") data = await app.verify(link, b.code);
      if (action === "attest")
        data = await app.attest(link, b.token, b.destination);
      if (action === "observe")
        data = await app.observe(link, b.token, b.destination);
      if (action === "evidence")
        data = await app.recipientEvidence(link, b.kind, b.hash);
      if (action === "sponsor")
        data = await app.sponsor(link, b.token, b.destination);
      if (action === "settle") data = await app.settle(link, b);
      if (action === "note") data = await app.recipientNote(link, b.envelope);
    }
  } else if (local && route === "GET /api/balance")
    data = { balance: app.localBalance(parts[2]) };
  else if (local && route === "POST /api/transfer") data = app.transfer(b);
  requireThat(data !== undefined, "Page unavailable.", 404);
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(data));
}
const server = http.createServer((req, res) =>
  handle(req, res).catch((err) => {
    const status = err.status || 502;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        error: err.status
          ? err.message
          : "Service unavailable. Your payment record is preserved. Refresh and retry.",
      }),
    );
  }),
);
server.requestTimeout = 15000;
server.listen(port, local ? "127.0.0.1" : env.HOST || "127.0.0.1", () =>
  console.log("Clainova " + mode + " at " + origin),
);
// Render's free plan sleeps after 15 minutes without visitors, and waking wipes
// invitations nobody has opened yet. GitHub's scheduled pings arrive only a few
// times a day, so the server also visits its own public address every 10 minutes.
if (env.RENDER_EXTERNAL_URL)
  setInterval(
    () => fetch(env.RENDER_EXTERNAL_URL + "/", { method: "HEAD", signal: AbortSignal.timeout(30000) }).catch(() => {}),
    10 * 60 * 1000,
  ).unref();
