//! The HTTP front of the verifier. All decisions live in `lib.rs`; this file
//! reads the environment, derives the key once and serves requests.
//!
//! Environment:
//!   VERIFIER_SEED                  64 hex characters (required, wiped from env after reading)
//!   VERIFIER_TOKEN                 bearer token, at least 32 characters (required)
//!   ESCROW_ADDRESS                 the ClainovaClaimsV4 address it may attest for (required)
//!   CHAIN_ID                       default 9800
//!   VERIFIER_LISTEN                default 127.0.0.1:8790
//!   VERIFIER_RATE_PER_MINUTE       default 120
//!   VERIFIER_MAX_DEADLINE_SECONDS  default 900
//!
//! `clainova-verifier --public-key` prints the public key for VERIFIER_SEED and
//! exits. It needs nothing else and opens no socket; tests use it to compare
//! keys with @qorechain/pqc.

use std::io::Read;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use clainova_verifier::{parse_seed, public_key_for_seed, Config, Verifier, MAX_BODY_BYTES};
use tiny_http::{Header, Response, Server};
use zeroize::Zeroize;

const WORKERS: usize = 4;

fn main() {
    if let Err(reason) = run() {
        eprintln!("clainova-verifier: {reason}");
        std::process::exit(1);
    }
}

/// Read the seed, then remove it from this process's environment and wipe the
/// copy we read, so only the derived key stays in memory.
fn take_seed() -> Result<[u8; 32], String> {
    let mut text = std::env::var("VERIFIER_SEED").map_err(|_| "VERIFIER_SEED is not set".to_string())?;
    // Single-threaded at this point, so changing the environment is safe.
    std::env::remove_var("VERIFIER_SEED");
    let seed = parse_seed(&text);
    text.zeroize();
    seed
}

fn run() -> Result<(), String> {
    let mut seed = take_seed()?;

    if std::env::args().nth(1).as_deref() == Some("--public-key") {
        println!("0x{}", hex::encode(public_key_for_seed(&seed)));
        seed.zeroize();
        return Ok(());
    }

    let config = Config::from_env(|name| std::env::var(name).ok())?;
    let listen = std::env::var("VERIFIER_LISTEN").unwrap_or_else(|_| "127.0.0.1:8790".into());
    let verifier = Arc::new(Verifier::new(seed, config)); // wipes `seed`
    let server = Arc::new(Server::http(&listen).map_err(|e| format!("cannot listen on {listen}: {e}"))?);
    eprintln!("clainova-verifier: listening on http://{listen}");
    eprintln!("clainova-verifier: public key {}…", &verifier.public_key_hex()[..18]);

    // A few workers, so one slow client cannot hold up the others.
    let workers: Vec<_> = (0..WORKERS)
        .map(|_| {
            let server = Arc::clone(&server);
            let verifier = Arc::clone(&verifier);
            std::thread::spawn(move || serve(&server, &verifier))
        })
        .collect();
    for worker in workers {
        let _ = worker.join();
    }
    Ok(())
}

fn serve(server: &Server, verifier: &Verifier) {
    while let Ok(mut request) = server.recv() {
        let method = request.method().as_str().to_uppercase();
        // Drop any query string; routes are exact paths.
        let path = request.url().split('?').next().unwrap_or("").to_string();
        let authorization = request
            .headers()
            .iter()
            .find(|h| h.field.equiv("Authorization"))
            .map(|h| h.value.as_str().to_string());

        // Read at most one byte past the limit, so oversized bodies are refused
        // without buffering them.
        let mut body = Vec::new();
        let limit = (MAX_BODY_BYTES + 1) as u64;
        if request.as_reader().take(limit).read_to_end(&mut body).is_err() {
            body.clear();
        }

        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let reply = verifier.handle(&method, &path, authorization.as_deref(), &body, now);
        // Log the outcome only: never the token, the body or the signature.
        eprintln!("{method} {path} -> {}", reply.status);

        let response = Response::from_string(reply.body)
            .with_status_code(reply.status)
            .with_header(Header::from_bytes("Content-Type", "application/json").expect("static header"))
            .with_header(Header::from_bytes("Cache-Control", "no-store").expect("static header"));
        let _ = request.respond(response);
    }
}
