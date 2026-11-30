//! Clainova's verifier, as a separate signing service.
//!
//! The web server used to hold the ML-DSA-87 verifier key in its own memory, so
//! anyone who broke into the web server could sign anything with it. This crate
//! moves the key into its own small process. The web server can still ask for
//! attestations, but only of one shape: the ClainovaClaimsV4 `message(...)`
//! bytes, for one escrow contract on one chain, with a short deadline. It can
//! never get a signature over bytes it chose.
//!
//! Everything that decides what gets signed lives in this file so it can be unit
//! tested without opening a socket. `main.rs` only wires it to HTTP.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use ml_dsa::{Keypair, MlDsa87, Seed, SigningKey};
use serde::Deserialize;
use sha3::{Digest, Keccak256};
use subtle::ConstantTimeEq;
use zeroize::Zeroize;

/// The chain the escrow lives on (QoreChain testnet EVM).
pub const DEFAULT_CHAIN_ID: u64 = 9800;
/// The web server asks for deadlines 5 minutes out; allow a little more.
pub const DEFAULT_MAX_DEADLINE_SECONDS: u64 = 900;
/// Signatures allowed per rolling minute.
pub const DEFAULT_RATE_PER_MINUTE: usize = 120;
/// No real attest request is anywhere near this big.
pub const MAX_BODY_BYTES: usize = 4096;
/// A bearer token shorter than this is too easy to guess.
pub const MIN_TOKEN_LENGTH: usize = 32;

/// keccak256 of some bytes.
pub fn keccak256(data: &[u8]) -> [u8; 32] {
    Keccak256::digest(data).into()
}

/// `DOMAIN = keccak256("Clainova/collect/v4")` in ClainovaClaimsV4.
pub fn domain() -> [u8; 32] {
    keccak256(b"Clainova/collect/v4")
}

/// The exact bytes ClainovaClaimsV4 asks each verifier to sign:
/// `abi.encode(DOMAIN, block.chainid, address(this), id, destination, deadline)`
/// with types (bytes32, uint256, address, bytes32, address, uint64).
///
/// Every one of those types is "static" in the ABI, so the encoding is simply
/// six 32-byte words, each value right-aligned and zero-padded on the left.
pub fn attestation_message(
    chain_id: u64,
    contract: &[u8; 20],
    id: &[u8; 32],
    destination: &[u8; 20],
    deadline: u64,
) -> Vec<u8> {
    let mut out = vec![0u8; 6 * 32];
    out[0..32].copy_from_slice(&domain());
    out[56..64].copy_from_slice(&chain_id.to_be_bytes()); // uint256, value fits in the last 8 bytes
    out[64 + 12..96].copy_from_slice(contract); // address: 12 zero bytes, then 20
    out[96..128].copy_from_slice(id);
    out[128 + 12..160].copy_from_slice(destination);
    out[160 + 24..192].copy_from_slice(&deadline.to_be_bytes()); // uint64
    out
}

/// `DOMAIN = keccak256("Clainova/collect/v5")` in ClainovaClaimsV5.
pub fn domain_v5() -> [u8; 32] {
    keccak256(b"Clainova/collect/v5")
}

/// The exact bytes ClainovaClaimsV5 asks each verifier to sign: V4's six words
/// under the V5 domain, then the payment's salted phone commitment, so the
/// signature also says which number was checked.
/// `abi.encode(DOMAIN, chainid, this, id, wallet, deadline, phoneCommit)`.
pub fn attestation_message_v5(
    chain_id: u64,
    contract: &[u8; 20],
    id: &[u8; 32],
    destination: &[u8; 20],
    deadline: u64,
    phone_commit: &[u8; 32],
) -> Vec<u8> {
    let mut out = attestation_message(chain_id, contract, id, destination, deadline);
    out[0..32].copy_from_slice(&domain_v5());
    out.extend_from_slice(phone_commit);
    out
}

/// "0x" + 40 hex characters, any case. Returns None for anything else.
pub fn parse_address(text: &str) -> Option<[u8; 20]> {
    parse_fixed::<20>(text)
}

/// "0x" + 64 hex characters, any case.
pub fn parse_bytes32(text: &str) -> Option<[u8; 32]> {
    parse_fixed::<32>(text)
}

fn parse_fixed<const N: usize>(text: &str) -> Option<[u8; N]> {
    let digits = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X"))?;
    if digits.len() != N * 2 {
        return None;
    }
    let mut out = [0u8; N];
    hex::decode_to_slice(digits, &mut out).ok()?;
    Some(out)
}

/// Settings read once at start. The bearer token is kept only as a hash.
pub struct Config {
    pub escrow: [u8; 20],
    pub chain_id: u64,
    pub max_deadline_seconds: u64,
    pub rate_per_minute: usize,
    token_digest: [u8; 32],
}

impl Config {
    pub fn new(escrow: [u8; 20], token: &str) -> Result<Self, String> {
        if token.len() < MIN_TOKEN_LENGTH {
            return Err(format!("VERIFIER_TOKEN must be at least {MIN_TOKEN_LENGTH} characters"));
        }
        if escrow == [0u8; 20] {
            return Err("ESCROW_ADDRESS must not be the zero address".into());
        }
        Ok(Self {
            escrow,
            chain_id: DEFAULT_CHAIN_ID,
            max_deadline_seconds: DEFAULT_MAX_DEADLINE_SECONDS,
            rate_per_minute: DEFAULT_RATE_PER_MINUTE,
            token_digest: keccak256(token.as_bytes()),
        })
    }

    /// Read every setting through `get` (the process environment in `main`).
    /// Never echoes a secret back in an error.
    pub fn from_env(get: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let escrow = get("ESCROW_ADDRESS")
            .as_deref()
            .and_then(parse_address)
            .ok_or("ESCROW_ADDRESS must be 0x followed by 40 hex characters")?;
        let token = get("VERIFIER_TOKEN").ok_or("VERIFIER_TOKEN is not set")?;
        let mut config = Self::new(escrow, token.trim())?;
        let number = |name: &str, default: u64| -> Result<u64, String> {
            match get(name) {
                None => Ok(default),
                Some(v) => v.trim().parse::<u64>().ok().filter(|n| *n > 0).ok_or(format!("{name} must be a positive whole number")),
            }
        };
        config.chain_id = number("CHAIN_ID", DEFAULT_CHAIN_ID)?;
        config.max_deadline_seconds = number("VERIFIER_MAX_DEADLINE_SECONDS", DEFAULT_MAX_DEADLINE_SECONDS)?;
        config.rate_per_minute = number("VERIFIER_RATE_PER_MINUTE", DEFAULT_RATE_PER_MINUTE as u64)? as usize;
        Ok(config)
    }
}

/// Turn a 64-character hex seed into 32 bytes. The caller wipes the text.
pub fn parse_seed(text: &str) -> Result<[u8; 32], String> {
    let digits = text.trim().trim_start_matches("0x");
    let mut seed = [0u8; 32];
    if digits.len() != 64 || hex::decode_to_slice(digits, &mut seed).is_err() {
        return Err("VERIFIER_SEED must be 64 hex characters".into());
    }
    Ok(seed)
}

/// The public key `@qorechain/pqc` `mldsa87.keygen(seed).publicKey` gives for
/// the same 32-byte seed (FIPS 204 ML-DSA.KeyGen_internal from xi).
pub fn public_key_for_seed(seed: &[u8; 32]) -> Vec<u8> {
    let key = SigningKey::<MlDsa87>::from_seed(&Seed::from(*seed));
    key.verifying_key().encode().to_vec()
}

/// What the HTTP layer sends back: a status code and a JSON body.
#[derive(Debug)]
pub struct Reply {
    pub status: u16,
    pub body: String,
}

impl Reply {
    fn json(status: u16, value: serde_json::Value) -> Self {
        Self { status, body: value.to_string() }
    }
    fn error(status: u16, reason: &str) -> Self {
        Self::json(status, serde_json::json!({ "error": reason }))
    }
}

/// The body of `POST /attest`. Unknown fields are refused so a typo never
/// silently signs something other than what the caller meant.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AttestRequest {
    contract: String,
    chain_id: u64,
    id: String,
    destination: String,
    deadline: u64,
    /// Present for ClainovaClaimsV5: the payment's phone commitment, bytes32.
    #[serde(default)]
    phone_commit: Option<String>,
}

/// The running service: the key, the settings and the rate limiter.
pub struct Verifier {
    key: SigningKey<MlDsa87>,
    public_key_hex: String,
    config: Config,
    recent: Mutex<VecDeque<Instant>>,
}

impl Verifier {
    /// Derive the key pair from the seed. The seed is wiped before returning;
    /// the `SigningKey` itself zeroizes on drop (ml-dsa's `zeroize` feature).
    pub fn new(mut seed: [u8; 32], config: Config) -> Self {
        let key = SigningKey::<MlDsa87>::from_seed(&Seed::from(seed));
        seed.zeroize();
        let public_key_hex = format!("0x{}", hex::encode(key.verifying_key().encode()));
        Self { key, public_key_hex, config, recent: Mutex::new(VecDeque::new()) }
    }

    pub fn public_key_hex(&self) -> &str {
        &self.public_key_hex
    }

    /// Answer one request. `now_unix` is the wall clock in seconds, passed in
    /// so tests can pin it.
    pub fn handle(&self, method: &str, path: &str, authorization: Option<&str>, body: &[u8], now_unix: u64) -> Reply {
        // Every endpoint needs the token, checked before anything else.
        if !self.authorized(authorization) {
            return Reply::error(401, "missing or wrong bearer token");
        }
        match (method, path) {
            ("GET", "/key") => Reply::json(200, serde_json::json!({ "publicKey": self.public_key_hex })),
            ("POST", "/attest") => self.attest(body, now_unix),
            (_, "/key") | (_, "/attest") => Reply::error(405, "method not allowed"),
            _ => Reply::error(404, "not found"),
        }
    }

    /// Constant-time token check. Both sides are hashed first so the compare
    /// also takes the same time whatever the length of the guess.
    fn authorized(&self, header: Option<&str>) -> bool {
        let Some(token) = header.and_then(|h| h.strip_prefix("Bearer ")) else {
            return false;
        };
        keccak256(token.trim().as_bytes()).ct_eq(&self.config.token_digest).into()
    }

    fn attest(&self, body: &[u8], now_unix: u64) -> Reply {
        if body.len() > MAX_BODY_BYTES {
            return Reply::error(413, "request too large");
        }
        let request: AttestRequest = match serde_json::from_slice(body) {
            Ok(r) => r,
            Err(_) => return Reply::error(400, "expected JSON {contract, chainId, id, destination, deadline}"),
        };
        let (Some(contract), Some(id), Some(destination)) = (
            parse_address(&request.contract),
            parse_bytes32(&request.id),
            parse_address(&request.destination),
        ) else {
            return Reply::error(400, "contract and destination must be 20-byte hex, id 32-byte hex");
        };
        // The heart of the isolation: only this escrow, only this chain.
        if contract != self.config.escrow {
            return Reply::error(403, "this verifier only attests for its own escrow contract");
        }
        if request.chain_id != self.config.chain_id {
            return Reply::error(403, "wrong chain id");
        }
        if destination == [0u8; 20] {
            return Reply::error(400, "destination must not be the zero address");
        }
        // A short, future deadline keeps a leaked attestation short-lived.
        if request.deadline <= now_unix || request.deadline > now_unix + self.config.max_deadline_seconds {
            return Reply::error(400, "deadline must be in the future and within the allowed window");
        }
        if !self.take_rate_slot() {
            return Reply::error(429, "too many signatures this minute");
        }
        let message = match request.phone_commit.as_deref() {
            None => attestation_message(self.config.chain_id, &contract, &id, &destination, request.deadline),
            Some(text) => match parse_bytes32(text) {
                Some(commit) if commit != [0u8; 32] => {
                    attestation_message_v5(self.config.chain_id, &contract, &id, &destination, request.deadline, &commit)
                }
                _ => return Reply::error(400, "phoneCommit must be a nonzero 32-byte hex"),
            },
        };
        match self.key.expanded_key().sign_deterministic(&message, &[]) {
            Ok(signature) => Reply::json(
                200,
                serde_json::json!({
                    "signature": format!("0x{}", hex::encode(signature.encode())),
                    "message": format!("0x{}", hex::encode(&message)),
                }),
            ),
            Err(_) => Reply::error(500, "signing failed"),
        }
    }

    /// Sliding one-minute window: at most `rate_per_minute` signatures.
    fn take_rate_slot(&self) -> bool {
        let now = Instant::now();
        let mut recent = self.recent.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        while recent.front().is_some_and(|t| now.duration_since(*t) >= Duration::from_secs(60)) {
            recent.pop_front();
        }
        if recent.len() >= self.config.rate_per_minute {
            return false;
        }
        recent.push_back(now);
        true
    }
}

/// Sign with the deterministic FIPS 204 variant and an empty context, exactly
/// what `@qorechain/pqc` `mldsa87.sign(secretKey, msg)` does by default.
/// Only used by tests, to prove both libraries give the same bytes.
#[cfg(test)]
fn sign_raw(seed: &[u8; 32], message: &[u8]) -> Vec<u8> {
    let key = SigningKey::<MlDsa87>::from_seed(&Seed::from(*seed));
    key.expanded_key().sign_deterministic(message, &[]).unwrap().encode().to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "test-token-0123456789abcdef0123456789abcdef";
    const ESCROW: &str = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
    const DESTINATION: &str = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    const NOW: u64 = 1_767_225_000;

    /// Generated in Node with the repo's ethers:
    /// AbiCoder.defaultAbiCoder().encode(
    ///   ["bytes32","uint256","address","bytes32","address","uint64"],
    ///   [id("Clainova/collect/v4"), 9800, ESCROW, "0x" + "ab".repeat(32), DESTINATION, 1767225600n])
    const ETHERS_VECTOR: &str = "61413e3031bbdb09a5d059afa166a4f5ddebe712896c3ff9878c96385c8ff00d00000000000000000000000000000000000000000000000000000000000026480000000000000000000000005fbdb2315678afecb367f032d93f642f64180aa3abababababababababababababababababababababababababababababababab00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8000000000000000000000000000000000000000000000000000000006955b900";

    /// From Node, seed = bytes 0..31:
    /// keccak256(mldsa87.keygen(seed).publicKey) and
    /// keccak256(mldsa87.sign(secretKey, ETHERS_VECTOR)) (deterministic by default).
    const PQC_PUBLIC_KEY_KECCAK: &str = "7bb573c30b006c0f2b40cf4f80d123d7ffd9f1c1845eeb9388b87b710b884bb4";
    const PQC_SIGNATURE_KECCAK: &str = "a9345bc65722ab5f16288f12acf44c01532cf43ed66759bace17e25b3313e2ec";

    fn counting_seed() -> [u8; 32] {
        core::array::from_fn(|i| i as u8)
    }

    fn verifier(rate: usize) -> Verifier {
        let mut config = Config::new(parse_address(ESCROW).unwrap(), TOKEN).unwrap();
        config.rate_per_minute = rate;
        Verifier::new(counting_seed(), config)
    }

    fn body(contract: &str, deadline: u64) -> Vec<u8> {
        serde_json::json!({
            "contract": contract, "chainId": 9800, "id": format!("0x{}", "ab".repeat(32)),
            "destination": DESTINATION, "deadline": deadline,
        })
        .to_string()
        .into_bytes()
    }

    fn bearer() -> String {
        format!("Bearer {TOKEN}")
    }

    #[test]
    fn v5_message_adds_the_phone_commitment_under_its_own_domain() {
        // ethers: id("Clainova/collect/v5")
        assert_eq!(hex::encode(domain_v5()), hex::encode(keccak256(b"Clainova/collect/v5")));
        let contract = parse_address(ESCROW).unwrap();
        let commit = [7u8; 32];
        let v4 = attestation_message(9800, &contract, &[0xab; 32], &[1u8; 20], 1767225600);
        let v5 = attestation_message_v5(9800, &contract, &[0xab; 32], &[1u8; 20], 1767225600, &commit);
        assert_eq!(v5.len(), 7 * 32);
        assert_ne!(v5[0..32], v4[0..32]);
        assert_eq!(v5[32..192], v4[32..192]);
        assert_eq!(v5[192..224], commit);
    }

    #[test]
    fn domain_matches_ethers_id() {
        assert_eq!(hex::encode(domain()), "61413e3031bbdb09a5d059afa166a4f5ddebe712896c3ff9878c96385c8ff00d");
    }

    #[test]
    fn abi_encoding_matches_ethers_vector() {
        let message = attestation_message(
            9800,
            &parse_address(ESCROW).unwrap(),
            &[0xab; 32],
            &parse_address(DESTINATION).unwrap(),
            1_767_225_600,
        );
        assert_eq!(hex::encode(&message), ETHERS_VECTOR);
    }

    #[test]
    fn public_key_matches_qorechain_pqc() {
        let public_key = public_key_for_seed(&counting_seed());
        assert_eq!(public_key.len(), 2592);
        assert_eq!(hex::encode(keccak256(&public_key)), PQC_PUBLIC_KEY_KECCAK);
    }

    #[test]
    fn signature_is_byte_identical_to_qorechain_pqc() {
        let signature = sign_raw(&counting_seed(), &hex::decode(ETHERS_VECTOR).unwrap());
        assert_eq!(signature.len(), 4627);
        assert_eq!(hex::encode(keccak256(&signature)), PQC_SIGNATURE_KECCAK);
    }

    #[test]
    fn attests_the_v4_message_for_its_own_escrow() {
        let v = verifier(10);
        let reply = v.handle("POST", "/attest", Some(&bearer()), &body(ESCROW, 1_767_225_600), NOW);
        assert_eq!(reply.status, 200, "{}", reply.body);
        let json: serde_json::Value = serde_json::from_str(&reply.body).unwrap();
        assert_eq!(json["message"], format!("0x{ETHERS_VECTOR}"));
        let signature = hex::decode(json["signature"].as_str().unwrap().trim_start_matches("0x")).unwrap();
        assert_eq!(hex::encode(keccak256(&signature)), PQC_SIGNATURE_KECCAK);
    }

    #[test]
    fn escrow_address_case_does_not_matter() {
        let v = verifier(10);
        let lower = ESCROW.to_lowercase();
        let reply = v.handle("POST", "/attest", Some(&bearer()), &body(&lower, 1_767_225_600), NOW);
        assert_eq!(reply.status, 200, "{}", reply.body);
    }

    #[test]
    fn refuses_another_contract() {
        let v = verifier(10);
        let other = "0x0000000000000000000000000000000000001234";
        let reply = v.handle("POST", "/attest", Some(&bearer()), &body(other, 1_767_225_600), NOW);
        assert_eq!(reply.status, 403);
        assert!(!reply.body.contains("signature"));
    }

    #[test]
    fn refuses_another_chain() {
        let v = verifier(10);
        let mut json: serde_json::Value = serde_json::from_slice(&body(ESCROW, 1_767_225_600)).unwrap();
        json["chainId"] = 1.into();
        let reply = v.handle("POST", "/attest", Some(&bearer()), json.to_string().as_bytes(), NOW);
        assert_eq!(reply.status, 403);
    }

    #[test]
    fn refuses_without_the_token() {
        let v = verifier(10);
        let wrong = "Bearer test-token-0123456789abcdef0123456789abcdeX";
        for header in [None, Some(""), Some(TOKEN), Some(wrong), Some("Basic abc")] {
            for (method, path) in [("GET", "/key"), ("POST", "/attest")] {
                let reply = v.handle(method, path, header, &body(ESCROW, 1_767_225_600), NOW);
                assert_eq!(reply.status, 401, "{method} {path} with {header:?}");
                assert!(!reply.body.contains("0x"));
            }
        }
    }

    #[test]
    fn key_endpoint_returns_the_public_key() {
        let v = verifier(10);
        let reply = v.handle("GET", "/key", Some(&bearer()), b"", NOW);
        assert_eq!(reply.status, 200);
        let json: serde_json::Value = serde_json::from_str(&reply.body).unwrap();
        let key = json["publicKey"].as_str().unwrap();
        assert_eq!(key.len(), 2 + 2592 * 2);
        assert_eq!(key, v.public_key_hex());
    }

    #[test]
    fn refuses_stale_or_far_deadlines() {
        let v = verifier(10);
        for deadline in [NOW - 1, NOW, NOW + DEFAULT_MAX_DEADLINE_SECONDS + 1] {
            let reply = v.handle("POST", "/attest", Some(&bearer()), &body(ESCROW, deadline), NOW);
            assert_eq!(reply.status, 400, "deadline {deadline}");
        }
    }

    #[test]
    fn refuses_malformed_or_extra_fields() {
        let v = verifier(10);
        let mut json: serde_json::Value = serde_json::from_slice(&body(ESCROW, 1_767_225_600)).unwrap();
        json["payload"] = "0xdeadbeef".into(); // an attempt to smuggle arbitrary bytes
        let reply = v.handle("POST", "/attest", Some(&bearer()), json.to_string().as_bytes(), NOW);
        assert_eq!(reply.status, 400);
        let reply = v.handle("POST", "/attest", Some(&bearer()), b"not json", NOW);
        assert_eq!(reply.status, 400);
        let reply = v.handle("POST", "/attest", Some(&bearer()), &vec![b' '; MAX_BODY_BYTES + 1], NOW);
        assert_eq!(reply.status, 413);
    }

    #[test]
    fn rate_limits_signatures() {
        let v = verifier(2);
        for expected in [200, 200, 429] {
            let reply = v.handle("POST", "/attest", Some(&bearer()), &body(ESCROW, 1_767_225_600), NOW);
            assert_eq!(reply.status, expected);
        }
    }

    #[test]
    fn unknown_routes_and_methods() {
        let v = verifier(10);
        assert_eq!(v.handle("GET", "/sign", Some(&bearer()), b"", NOW).status, 404);
        assert_eq!(v.handle("GET", "/attest", Some(&bearer()), b"", NOW).status, 405);
    }

    #[test]
    fn config_from_env_checks_its_inputs() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| pairs.iter().find(|(k, _)| *k == name).map(|(_, v)| v.to_string())
        };
        assert!(Config::from_env(env(&[("ESCROW_ADDRESS", ESCROW), ("VERIFIER_TOKEN", TOKEN)])).is_ok());
        assert!(Config::from_env(env(&[("ESCROW_ADDRESS", ESCROW), ("VERIFIER_TOKEN", "short")])).is_err());
        assert!(Config::from_env(env(&[("ESCROW_ADDRESS", "0x12"), ("VERIFIER_TOKEN", TOKEN)])).is_err());
        let custom = Config::from_env(env(&[
            ("ESCROW_ADDRESS", ESCROW),
            ("VERIFIER_TOKEN", TOKEN),
            ("CHAIN_ID", "31337"),
            ("VERIFIER_RATE_PER_MINUTE", "5"),
        ]))
        .unwrap();
        assert_eq!((custom.chain_id, custom.rate_per_minute), (31337, 5));
        assert!(parse_seed("zz").is_err());
        assert_eq!(parse_seed(&"01".repeat(32)).unwrap(), [1u8; 32]);
    }
}
