# The ML-DSA-87 verifier as its own program (rust/verifier). The web server
# starts it, hands it the seed and keeps only the public key and a token.
FROM rust:1.99-slim-bookworm AS verifier
WORKDIR /src
COPY rust ./rust
RUN cd rust && cargo build --release --locked -p clainova-verifier

# One process tree and one volume: SQLite and the sponsor queue expect a single instance.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev && mkdir -p /data && chown node:node /data
COPY --from=verifier /src/rust/target/release/clainova-verifier /app/bin/clainova-verifier
ENV MODE=testnet HOST=0.0.0.0 PORT=8080 DATA_DIR=/data
USER node
EXPOSE 8080
CMD ["node", "server/start.mjs"]
