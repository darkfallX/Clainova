import fs from "node:fs";
import solc from "solc";
// `eol` rewrites the sources' line endings before compiling: "lf" as git stores
// them, "crlf" as a Windows checkout writes them. Only the metadata hash at the
// end of the code depends on it; scripts/reverify.mjs tries both.
export function compile(files, { eol } = {}) {
  const sources = Object.fromEntries(
    files.map((name) => [name, { content: lineEndings(fs.readFileSync(name, "utf8"), eol) }]),
  );
  const input = {
    language: "Solidity",
    sources,
    settings: {
      evmVersion: "paris",
      optimizer: { enabled: true, runs: 200 },
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "evm.deployedBytecode.immutableReferences"],
        },
      },
    },
  };
  const result = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors =
    result.errors?.filter((item) => item.severity === "error") || [];
  if (errors.length)
    throw new Error(errors.map((item) => item.formattedMessage).join("\n"));
  return Object.assign({}, ...Object.values(result.contracts));
}

function lineEndings(text, eol) {
  if (!eol) return text;
  const lf = text.replace(/\r\n/g, "\n");
  return eol === "crlf" ? lf.replace(/\n/g, "\r\n") : lf;
}
