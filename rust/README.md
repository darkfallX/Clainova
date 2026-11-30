# Clainova in Rust

Two small Rust pieces that sit beside the Node app. Neither changes how the app
works today; both are drop-in.

| Folder | What it is | Output |
|---|---|---|
| `verifier/` | The ML-DSA-87 verifier key in its own process, signing only ClainovaClaimsV4 attestations | `target/release/clainova-verifier(.exe)` |
| `verify-wasm/` | ML-DSA-87 verification compiled to WebAssembly, for checking receipts in the browser | `web/mldsa87-verify.wasm` (≈51 KB, committed) + `web/wasm-verify.js` |

Both use RustCrypto's [`ml-dsa`](https://crates.io/crates/ml-dsa) 0.1.2 (FIPS 204
final). Its keys and signatures are byte-identical to `@qorechain/pqc`: the same
32-byte seed gives the same public key, and deterministic signing (the
`@qorechain/pqc` default) gives the same signature bytes. Unit tests and
`tests/rust-interop.test.mjs` check both.

## Build

Needs Rust (stable) and, for the WebAssembly, the `wasm32-unknown-unknown` target
(`rustup target add wasm32-unknown-unknown`). No wasm-pack or wasm-bindgen.

```sh
cd rust
cargo test                                   # both crates
cargo build --release -p clainova-verifier   # the signing service
cargo build -p verify-wasm --target wasm32-unknown-unknown --profile wasm
cp target/wasm32-unknown-unknown/wasm/verify_wasm.wasm ../web/mldsa87-verify.wasm
```

Then from the repo root: `node --test tests/rust-interop.test.mjs`. The key
comparison runs only when `rust/target/{release,debug}/clainova-verifier` exists;
otherwise it is skipped with a note. The WebAssembly check always runs, against
the committed `web/mldsa87-verify.wasm`, so CI needs no Rust.

## The verifier service (`verifier/`)

### Why

The web server held `VERIFIER_SEED` and the derived ML-DSA-87 secret key in its
own memory. Anyone who got code running in the web server could sign any bytes
with the escrow's verifier key. With this service:

- **Key isolation.** The seed is read once at start, removed from the process
  environment, and the copy is wiped. Only the derived key stays, inside a
  process that does nothing but sign. The web server no longer needs the seed.
- **Message-shape restriction.** There is no "sign these bytes" endpoint. The
  service builds the attestation itself:
  `abi.encode(keccak256("Clainova/collect/v4"), chainId, escrow, id, destination, deadline)`,
  exactly `ClainovaClaimsV4.message(...)`. It refuses any contract other than
  `ESCROW_ADDRESS`, any chain other than `CHAIN_ID`, a zero destination, unknown
  JSON fields, and any deadline in the past or more than 15 minutes ahead. A
  compromised web server can still ask for attestations for that escrow (it is
  the party meant to ask), but it can never get a signature over other bytes,
  for another contract or chain, or one that lasts long.
- **Token.** Every request needs `Authorization: Bearer <VERIFIER_TOKEN>`
  (at least 32 characters). The service keeps only a keccak256 hash of the token
  and compares hashes in constant time.
- **Rate limit.** At most 120 signatures in any rolling minute (configurable),
  so even a stolen token cannot mint attestations in bulk.
- Bodies over 4 KB are refused; logs show method, path and status only, never
  the token, body or signature. It listens on `127.0.0.1` by default.

Not covered: the service trusts whoever holds the token to have checked the
payment link, code and recipient approval first. That is still the web server's
job; the contract also checks the link secret and the recipient's own ML-DSA-87
signature, so an attestation alone cannot move funds.

### Run

```sh
VERIFIER_SEED=<64 hex> \
VERIFIER_TOKEN=<random, 32+ chars> \
ESCROW_ADDRESS=0x<ClainovaClaimsV4 address> \
./target/release/clainova-verifier
```

| Variable | Default | Meaning |
|---|---|---|
| `VERIFIER_SEED` | required | 32-byte ML-DSA-87 seed (ξ), hex. Same value the web server uses today. |
| `VERIFIER_TOKEN` | required | Shared bearer token, 32+ characters. |
| `ESCROW_ADDRESS` | required | The only contract it will attest for. |
| `CHAIN_ID` | `9800` | The only chain it will attest for. |
| `VERIFIER_LISTEN` | `127.0.0.1:8790` | Address and port. |
| `VERIFIER_RATE_PER_MINUTE` | `120` | Signatures per rolling minute. |
| `VERIFIER_MAX_DEADLINE_SECONDS` | `900` | Latest allowed deadline, from now. |

`clainova-verifier --public-key` prints the public key for `VERIFIER_SEED` and
exits, opening no socket.

### Endpoints

All need `Authorization: Bearer <token>`; without it the answer is `401`.

`GET /key` → `200 {"publicKey":"0x…"}` (2592 bytes, hex).

`POST /attest` with

```json
{ "contract": "0x…", "chainId": 9800, "id": "0x…(32 bytes)", "destination": "0x…(20 bytes)", "deadline": 1767225600 }
```

→ `200 {"signature":"0x…(4627 bytes)","message":"0x…(192 bytes)"}`. `message` is
the exact bytes signed, so the caller can compare it with its own encoding.

Refusals: `400` bad JSON, bad hex, zero destination or deadline out of window;
`403` another contract or chain; `405`/`404` wrong method or path; `413` body too
large; `429` rate limit.

### How the Node server uses it

The Docker image builds `clainova-verifier` and puts it at `/app/bin/clainova-verifier`. On start, `server/start.mjs` launches it with the seed, a random token made for that run, the escrow address and the chain id, waits for `GET /key`, and then removes `VERIFIER_SEED` from its own environment. Every attestation goes through `POST /attest` (`remoteAuthority` in `server/network.mjs`), and the server checks that the bytes the verifier signed are exactly the message it expects. If the verifier stops, the web server exits so the host restarts both together; it never falls back to signing with a seed it no longer has. Without the binary (local runs, tests) the key stays in the web server, and `/api/health` reports `verifier` as `in-process` or `separate process (Rust)`.

Checked against Diana on 30 November 2026: an attestation signed by this program was accepted by the live ClainovaClaimsV4 in a read-only claim (the same with one bit flipped was refused), and a full send, collect and spend went through it.

## The browser verifier (`verify-wasm/`)

A `cdylib` with no imports. It exports `memory`, `alloc(len)`, `dealloc(ptr, len)`
and `verify(pk, pkLen, msg, msgLen, sig, sigLen) -> 1|0`. `web/wasm-verify.js`
loads it once and exposes:

```js
import { wasmVerify, loadWasmVerifier } from "./wasm-verify.js";
await wasmVerify(publicKeyBytes, messageBytes, signatureBytes); // -> true / false
```

In the browser it fetches `/mldsa87-verify.wasm`. In Node, pass the bytes:
`await loadWasmVerifier(fs.readFileSync("web/mldsa87-verify.wasm"))`, or
`wasmVerify(pk, msg, sig, { wasm: bytes })`. It returns `false` for any malformed
input and throws only if the module cannot be loaded, so a page can tell "bad
signature" from "could not check".

Serving it needs three changes outside this folder that are not made yet:

1. `scripts/build.mjs`: add `"mldsa87-verify.wasm"` to the list of files copied
   from `web/` into `dist/`.
2. `server/start.mjs`: add
   `"/mldsa87-verify.wasm": ["mldsa87-verify.wasm", "application/wasm"]` to
   `staticFiles`.
3. `server/start.mjs`: the Content-Security-Policy has `script-src 'self'`,
   which blocks WebAssembly compilation in browsers. Change it to
   `script-src 'self' 'wasm-unsafe-eval'` (this allows compiling wasm only, not
   JavaScript `eval`).

Size: the `wasm` profile in `Cargo.toml` uses `opt-level = "z"`, LTO, one
codegen unit, `panic = "abort"` and stripping.
