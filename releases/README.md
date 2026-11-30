# Signed releases

Each release lists the SHA-256 of every file in one commit, signed with an ML-DSA-87 release key kept offline on the builder's PC. The public key is [release-key.pub](release-key.pub), fingerprint (SHA-256 of the key):

`04d044431b0d3a78fe28e50980e3ec4c339f6bc05d1825d5056a3d084625d362`

| Release | Commit | Files |
|---|---|---|
| [v4-2026-11-30](v4-2026-11-30.json) | `eefb4eea41a66855372fa458de67f1407a3c2c7e` | 95 |

Check a release against git, from a full clone:

```
node scripts/release.mjs verify releases/v4-2026-11-30.json
```

Check a downloaded copy of the source, such as GitHub's zip of that commit:

```
node scripts/release.mjs verify releases/v4-2026-11-30.json --dir <unpacked folder>
```

The check refuses a release whose file list, commit or name was edited after signing, one signed by another key, and any file that is missing or differs by a single byte. Compare the fingerprint above with the one in the README before trusting it.
