// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// Shared by the Foundry suite: cheatcodes, real ML-DSA-87 through vm.ffi, and
// doubles for Diana's pqcVerify (0x0a01) and pqcKeyStatus (0x0a02).
// Foundry's cheatcodes. ffi is declared view so the pqcVerify double below can be
// reached by the escrow's staticcall; the selector is the same.
interface Vm {
    function ffi(string[] calldata command) external view returns (bytes memory);
    function etch(address target, bytes calldata code) external;
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
    function expectRevert(bytes calldata message) external;
    function assume(bool condition) external pure;
    function toString(bytes calldata value) external pure returns (string memory);
    function toString(bytes32 value) external pure returns (string memory);
}

Vm constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

library Pqc {
    function key(bytes32 seed) internal view returns (bytes memory) {
        string[] memory c = new string[](4);
        (c[0], c[1], c[2]) = ("node", "tests/foundry/pqc.mjs", "key");
        c[3] = VM.toString(seed);
        return VM.ffi(c);
    }

    /// One real ML-DSA-87 signature.
    function sign(bytes32 seed, bytes memory message) internal view returns (bytes memory) {
        string[] memory c = new string[](5);
        (c[0], c[1], c[2]) = ("node", "tests/foundry/pqc.mjs", "sign");
        (c[3], c[4]) = (VM.toString(seed), VM.toString(message));
        return VM.ffi(c);
    }

    /// Two real ML-DSA-87 signatures in one process.
    function sign2(bytes32 seedA, bytes memory a, bytes32 seedB, bytes memory b)
        internal
        view
        returns (bytes memory sigA, bytes memory sigB)
    {
        string[] memory c = new string[](7);
        (c[0], c[1], c[2]) = ("node", "tests/foundry/pqc.mjs", "sign");
        (c[3], c[4], c[5], c[6]) = (VM.toString(seedA), VM.toString(a), VM.toString(seedB), VM.toString(b));
        return abi.decode(VM.ffi(c), (bytes, bytes));
    }

    function verify(bytes memory k, bytes memory sig, bytes memory message) internal view returns (bool) {
        string[] memory c = new string[](6);
        (c[0], c[1], c[2]) = ("node", "tests/foundry/pqc.mjs", "verify");
        (c[3], c[4], c[5]) = (VM.toString(k), VM.toString(sig), VM.toString(message));
        return abi.decode(VM.ffi(c), (bool));
    }
}

/// pqcVerify (0x0a01) double that runs real FIPS-204 verification (the QoreChain pqc package).
contract FfiPqcVerify {
    function pqcVerify(bytes calldata key, bytes calldata signature, bytes calldata message) external view returns (bool) {
        return Pqc.verify(key, signature, message);
    }
}

/// pqcKeyStatus (0x0a02) double: the key each account registered.
contract KeyStatus {
    mapping(address => bytes) public keys;

    function set(address account, bytes calldata key) external {
        keys[account] = key;
    }

    function pqcKeyStatus(address account) external view returns (bool, uint8, bytes memory, bool) {
        bytes memory k = keys[account];
        return (k.length > 0, 1, k, k.length > 0);
    }
}

contract Token {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

