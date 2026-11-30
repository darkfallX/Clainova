// ML-DSA-87 verification in WebAssembly, built from Rust (rust/verify-wasm).
// It shares no code with @qorechain/pqc, so a receipt it accepts has been
// checked by a second, independent implementation of FIPS 204.
//
// The module has no imports and exports memory, alloc, dealloc and verify.
// This loader copies the three byte arrays into wasm memory, calls verify and
// frees them again.

const PUBLIC_KEY_BYTES = 2592;
const SIGNATURE_BYTES = 4627;
const DEFAULT_URL = "/mldsa87-verify.wasm";

let ready = null; // one shared instance per page (or per Node process)

// Load the module once. `source` may be wasm bytes (ArrayBuffer or Uint8Array,
// as Node tests pass), a compiled WebAssembly.Module, or a URL to fetch.
// Without one it fetches /mldsa87-verify.wasm from this site.
export function loadWasmVerifier(source = DEFAULT_URL) {
  if (!ready) {
    ready = instantiate(source).catch((err) => {
      ready = null; // let a later call try again, e.g. after a network blip
      throw err;
    });
  }
  return ready;
}

async function instantiate(source) {
  if (source instanceof WebAssembly.Module) {
    return (await WebAssembly.instantiate(source, {})).exports;
  }
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
    return (await WebAssembly.instantiate(source, {})).instance.exports;
  }
  const response = await fetch(source);
  if (!response.ok) throw new Error("Could not load the ML-DSA-87 verifier (" + response.status + ").");
  // Streaming compile needs the application/wasm type; fall back if the server sends another.
  if (WebAssembly.instantiateStreaming && response.headers.get("content-type")?.startsWith("application/wasm")) {
    return (await WebAssembly.instantiateStreaming(response, {})).instance.exports;
  }
  return (await WebAssembly.instantiate(await response.arrayBuffer(), {})).instance.exports;
}

const isBytes = (value) => value instanceof Uint8Array;

// Returns true only for a valid ML-DSA-87 signature over messageBytes under
// publicKeyBytes (empty context, as @qorechain/pqc signs). Malformed input is
// just "not valid". It throws only if the module itself cannot be loaded, so a
// caller can tell "signature is bad" from "could not check".
export async function wasmVerify(publicKeyBytes, messageBytes, signatureBytes, { wasm } = {}) {
  const exports = await loadWasmVerifier(wasm);
  if (!isBytes(publicKeyBytes) || !isBytes(messageBytes) || !isBytes(signatureBytes)) return false;
  if (publicKeyBytes.length !== PUBLIC_KEY_BYTES || signatureBytes.length !== SIGNATURE_BYTES) return false;

  const inputs = [publicKeyBytes, messageBytes, signatureBytes];
  const pointers = inputs.map((bytes) => exports.alloc(bytes.length));
  try {
    // Read memory.buffer only after every alloc: growing memory replaces it.
    const memory = new Uint8Array(exports.memory.buffer);
    inputs.forEach((bytes, i) => memory.set(bytes, pointers[i]));
    return (
      exports.verify(
        pointers[0], publicKeyBytes.length,
        pointers[1], messageBytes.length,
        pointers[2], signatureBytes.length,
      ) === 1
    );
  } finally {
    inputs.forEach((bytes, i) => exports.dealloc(pointers[i], bytes.length));
  }
}
