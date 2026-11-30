// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ClainovaPocket, ClainovaPocketFactory, IPocketToken} from "../../contracts/ClainovaPocket.sol";
import {VM, Pqc, FfiPqcVerify, KeyStatus, Token} from "./Pqc.sol";

abstract contract PocketSetup {
    bytes32 constant OWNER_SEED = keccak256("pocket owner seed");
    bytes32 constant THIEF_SEED = keccak256("pocket thief seed");
    bytes32 constant VERIFIER_SEED = keccak256("pocket verifier seed");
    address constant OWNER = address(0x0E1);
    address constant SHOP = address(0x5409);
    uint128 constant LIMIT = 5_000_000;
    uint256 constant START = 100_000_000;

    ClainovaPocket pocket;
    Token token;
    KeyStatus registry;
    bytes verifierKey;

    function _deploy() internal {
        VM.etch(address(0x0a01), address(new FfiPqcVerify()).code);
        VM.etch(address(0x0a02), address(new KeyStatus()).code);
        registry = KeyStatus(address(0x0a02));
        token = new Token();
        registry.set(OWNER, Pqc.key(OWNER_SEED));
        verifierKey = Pqc.key(VERIFIER_SEED);
        ClainovaPocketFactory factory = new ClainovaPocketFactory(IPocketToken(address(token)));
        VM.prank(OWNER);
        pocket = ClainovaPocket(factory.create(keccak256(verifierKey), LIMIT));
        token.mint(address(pocket), START);
    }

    function _send(bytes32 seed, address to, uint128 amount) internal {
        uint64 deadline = uint64(block.timestamp + 300);
        bytes memory sig = Pqc.sign(seed, pocket.sendMessage(to, amount, pocket.nonce(), deadline));
        pocket.send(to, amount, deadline, sig);
    }
}

contract ClainovaPocketTest is PocketSetup {
    function setUp() public {
        VM.warp(1_800_000_000);
        _deploy();
    }

    /// Two sends on one day go through only while together they stay under the limit.
    /// forge-config: default.fuzz.runs = 24
    function testFuzz_dailyLimit(uint128 a, uint128 b) public {
        a = uint128(1 + (a % LIMIT));
        b = uint128(1 + (b % LIMIT));
        _send(OWNER_SEED, SHOP, a);
        uint64 deadline = uint64(block.timestamp + 300);
        bytes memory sig = Pqc.sign(OWNER_SEED, pocket.sendMessage(SHOP, b, pocket.nonce(), deadline));
        if (a + b > LIMIT) VM.expectRevert(bytes("Over the daily limit"));
        pocket.send(SHOP, b, deadline, sig);
        require(token.balanceOf(SHOP) == (a + b > LIMIT ? a : a + b), "paid");
    }

    /// A real ML-DSA-87 signature from any other key moves nothing.
    /// forge-config: default.fuzz.runs = 16
    function testFuzz_otherKeysCannotSend(bytes32 seed) public {
        VM.assume(seed != OWNER_SEED);
        uint64 deadline = uint64(block.timestamp + 300);
        bytes memory sig = Pqc.sign(seed, pocket.sendMessage(SHOP, 1, 0, deadline));
        VM.expectRevert(bytes("Invalid owner signature"));
        pocket.send(SHOP, 1, deadline, sig);
    }
}

/// The owner spends, time passes, the owner lowers the limit, and a thief who holds
/// only a key of their own keeps trying: to send, to raise the limit, and to move
/// the pocket with a recovery attested by their own key.
contract PocketHandler is PocketSetup {
    uint256 public sent;
    uint256 public stolen;
    uint256 public raisedWithoutPhone;
    uint256 public movedByThief;
    uint256 public maxPerDay;
    mapping(uint256 => uint256) public perDay;
    address constant THIEF = address(0x7E1F);

    constructor() {
        _deploy();
        registry.set(THIEF, Pqc.key(THIEF_SEED));
        maxPerDay = LIMIT;
    }

    function send(uint64 amount) external {
        uint128 a = uint128(1 + (amount % LIMIT));
        uint256 today = block.timestamp / 1 days;
        if (pocket.day() == today && pocket.spentToday() + a > pocket.dailyLimit()) return;
        if (pocket.day() != today && a > pocket.dailyLimit()) return;
        _send(OWNER_SEED, SHOP, a);
        sent += a;
        perDay[today] += a;
    }

    function wait(uint32 secs) external {
        VM.warp(block.timestamp + (secs % 2 days));
    }

    function lower(uint64 limit) external {
        uint128 n = uint128(1 + (limit % pocket.dailyLimit()));
        uint64 deadline = uint64(block.timestamp + 300);
        bytes memory sig = Pqc.sign(OWNER_SEED, pocket.limitMessage(n, pocket.nonce(), deadline));
        pocket.setLimit(n, deadline, sig, "", "");
    }

    function thiefSends(uint64 amount) external {
        uint64 deadline = uint64(block.timestamp + 300);
        bytes memory sig = Pqc.sign(THIEF_SEED, pocket.sendMessage(THIEF, uint128(1 + amount % LIMIT), pocket.nonce(), deadline));
        try pocket.send(THIEF, uint128(1 + amount % LIMIT), deadline, sig) {
            stolen++;
        } catch {}
    }

    function thiefRaises(uint64 limit) external {
        uint128 n = uint128(uint256(pocket.dailyLimit()) + 1 + (limit % 1e9));
        uint64 deadline = uint64(block.timestamp + 300);
        bytes memory bytes_ = pocket.limitMessage(n, pocket.nonce(), deadline);
        // The thief has stolen the owner's device key, but not the phone.
        (bytes memory ownerSig, bytes memory ownAttestation) = Pqc.sign2(OWNER_SEED, bytes_, THIEF_SEED, bytes_);
        try pocket.setLimit(n, deadline, ownerSig, Pqc.key(THIEF_SEED), ownAttestation) {
            raisedWithoutPhone++;
        } catch {}
    }

    function thiefRecovers() external {
        uint64 deadline = uint64(block.timestamp + 300);
        bytes memory att = Pqc.sign(THIEF_SEED, pocket.recoverMessage(THIEF, pocket.recoveryNonce(), deadline));
        try pocket.startRecovery(THIEF, deadline, Pqc.key(THIEF_SEED), att) {
            movedByThief++;
        } catch {}
    }

    function pocketAddress() external view returns (address) {
        return address(pocket);
    }

    function tokenAddress() external view returns (address) {
        return address(token);
    }
}

contract ClainovaPocketInvariants {
    PocketHandler handler;

    function setUp() public {
        VM.warp(1_800_000_000);
        handler = new PocketHandler();
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    /// Only the owner's sends left the pocket, to the penny.
    /// forge-config: default.invariant.runs = 16
    function invariant_onlyOwnerSendsLeave() public view {
        uint256 held = Token(handler.tokenAddress()).balanceOf(handler.pocketAddress());
        require(held == 100_000_000 - handler.sent(), "pocket balance != start - owner's sends");
    }

    /// The thief never sent, never lifted the limit and never queued a move.
    /// forge-config: default.invariant.runs = 16
    function invariant_thiefGetsNothing() public view {
        require(handler.stolen() == 0 && handler.raisedWithoutPhone() == 0 && handler.movedByThief() == 0, "thief succeeded");
        ClainovaPocket p = ClainovaPocket(handler.pocketAddress());
        require(p.owner() == address(0x0E1) && p.pendingOwner() == address(0), "pocket moved");
    }

    /// No day ever spent more than the starting limit, the most it can be without the
    /// phone. (The owner may lower the limit below what was already spent that day;
    /// then nothing more goes out until the next day.)
    /// forge-config: default.invariant.runs = 16
    function invariant_dailySpendBounded() public view {
        ClainovaPocket p = ClainovaPocket(handler.pocketAddress());
        require(p.dailyLimit() <= 5_000_000 && p.spentToday() <= 5_000_000, "limit raised");
        require(handler.perDay(block.timestamp / 1 days) <= 5_000_000, "day over limit");
    }
}
