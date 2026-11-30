// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ClainovaClaimsV4, IFestUSD} from "../../contracts/ClainovaClaimsV4.sol";
import {VM, Pqc, FfiPqcVerify, KeyStatus, Token} from "./Pqc.sol";

abstract contract Setup {
    bytes32 constant VERIFIER = keccak256("clainova verifier seed");
    bytes32 constant GUARDIAN = keccak256("clainova guardian seed");
    bytes32 constant RECIPIENT = keccak256("clainova recipient seed");
    address constant ALICE = address(0xA11CE);
    address constant MALLORY = address(0xBAD);

    ClainovaClaimsV4 escrow;
    Token token;
    KeyStatus registry;
    bytes verifierKey;
    bytes recipientKey;

    function _deploy() internal {
        VM.etch(address(0x0a01), address(new FfiPqcVerify()).code);
        VM.etch(address(0x0a02), address(new KeyStatus()).code);
        registry = KeyStatus(address(0x0a02));
        token = new Token();
        verifierKey = Pqc.key(VERIFIER);
        recipientKey = Pqc.key(RECIPIENT);
        bytes[] memory keys = new bytes[](1);
        keys[0] = verifierKey;
        escrow = new ClainovaClaimsV4(IFestUSD(address(token)), keys, 1, Pqc.key(GUARDIAN));
        registry.set(ALICE, recipientKey);
        // Mallory registers a real key of her own.
        registry.set(MALLORY, Pqc.key(keccak256("mallory")));
    }

    /// The recipient's own signature and the verifier's attestation, both real.
    function _proof(bytes32 id, address to, uint64 deadline) internal view returns (bytes memory mine, bytes[] memory att) {
        bytes memory a;
        (mine, a) = Pqc.sign2(RECIPIENT, escrow.recipientMessage(id, to, deadline), VERIFIER, escrow.message(id, to, deadline));
        att = new bytes[](1);
        att[0] = a;
    }
}

contract ClainovaV4Test is Setup {
    uint256 seq;

    function setUp() public {
        VM.warp(1_800_000_000);
        _deploy();
        token.mint(address(this), 1e15);
        token.approve(address(escrow), type(uint256).max);
    }

    function _fund(uint128 amount, uint64 expiry, bytes32 secret) internal returns (bytes32 id) {
        bytes32 salt = bytes32(++seq);
        id = escrow.fund(salt, amount, expiry, keccak256(abi.encodePacked(secret)));
    }

    function test_claimWithRealSignatures() public {
        bytes32 secret = keccak256("link secret");
        bytes32 id = _fund(5_000_000, uint64(block.timestamp + 600), secret);
        uint64 deadline = uint64(block.timestamp + 300);
        (bytes memory mine, bytes[] memory att) = _proof(id, ALICE, deadline);
        VM.prank(ALICE);
        escrow.claim(id, deadline, secret, att, mine);
        require(token.balanceOf(ALICE) == 5_000_000, "recipient not paid");
        require(token.balanceOf(address(escrow)) == 0, "escrow kept money");
    }

    /// Any single changed byte in either real signature is refused by real verification.
    /// forge-config: default.fuzz.runs = 64
    function testFuzz_changedByteRefused(uint16 index, uint8 mask, bool attestation) public {
        VM.assume(mask != 0);
        bytes32 secret = keccak256("link secret");
        bytes32 id = _fund(1_000_000, uint64(block.timestamp + 600), secret);
        uint64 deadline = uint64(block.timestamp + 300);
        (bytes memory mine, bytes[] memory att) = _proof(id, ALICE, deadline);
        uint256 i = uint256(index) % 4627;
        if (attestation) {
            att[0][i] = bytes1(uint8(att[0][i]) ^ mask);
            VM.expectRevert(bytes("Invalid attestation"));
        } else {
            mine[i] = bytes1(uint8(mine[i]) ^ mask);
            VM.expectRevert(bytes("Invalid recipient signature"));
        }
        VM.prank(ALICE);
        escrow.claim(id, deadline, secret, att, mine);
    }

    /// Valid signatures for Alice don't let anyone else collect, even with their own real key.
    /// forge-config: default.fuzz.runs = 16
    function testFuzz_onlyTheSignedWalletCollects(bytes32 thiefSeed) public {
        bytes32 secret = keccak256("link secret");
        bytes32 id = _fund(1_000_000, uint64(block.timestamp + 600), secret);
        uint64 deadline = uint64(block.timestamp + 300);
        (bytes memory mine, bytes[] memory att) = _proof(id, ALICE, deadline);
        registry.set(MALLORY, Pqc.key(thiefSeed));
        VM.prank(MALLORY);
        VM.expectRevert(bytes("Invalid recipient signature"));
        escrow.claim(id, deadline, secret, att, mine);
    }

    /// Every wrong link secret is refused before any signature is checked.
    function testFuzz_wrongSecretRefused(bytes32 guess) public {
        bytes32 secret = keccak256("link secret");
        VM.assume(guess != secret);
        bytes32 id = _fund(1_000_000, uint64(block.timestamp + 600), secret);
        VM.prank(ALICE);
        VM.expectRevert(bytes("Wrong link secret"));
        escrow.claim(id, uint64(block.timestamp + 300), guess, new bytes[](1), "");
    }

    /// Refunds split exactly: the sender's share plus the tip is the whole payment,
    /// the tip is 0.5% capped at 0.1 fUSD, and the sender never tips itself.
    function testFuzz_refundSplit(uint128 amount, uint32 late, bool byOther) public {
        amount = uint128(bound(amount, 1, 1e14));
        uint64 expiry = uint64(block.timestamp + 600);
        bytes32 id = _fund(amount, expiry, keccak256("s"));
        VM.warp(expiry + uint256(late) % 30 days);
        uint256 before = token.balanceOf(address(this));
        uint256 tip = byOther ? (uint256(amount) * 50) / 10000 : 0;
        if (tip > 100000) tip = 100000;
        if (byOther) VM.prank(MALLORY);
        escrow.refund(id);
        require(token.balanceOf(address(this)) - before == amount - tip, "sender share");
        require(token.balanceOf(MALLORY) == tip, "tip");
        require(token.balanceOf(address(escrow)) == 0, "escrow kept money");
    }

    /// Never refunded a second earlier than expiry, whoever asks.
    function testFuzz_noEarlyRefund(uint32 early, bool byOther) public {
        uint64 expiry = uint64(block.timestamp + 600);
        bytes32 id = _fund(1000, expiry, keccak256("s"));
        VM.warp(expiry - 1 - (uint256(early) % 600));
        if (byOther) VM.prank(MALLORY);
        VM.expectRevert(bytes("Refund unavailable"));
        escrow.refund(id);
    }

    function bound(uint256 x, uint256 lo, uint256 hi) internal pure returns (uint256) {
        return lo + (x % (hi - lo + 1));
    }
}

/// Random sequences of funding, batches, claims with real signatures, refunds and
/// time passing. The invariants are checked after every call.
contract Handler is Setup {
    bytes32[] public ids;
    mapping(bytes32 => bytes32) secretOf;
    mapping(bytes32 => uint8) public state; // 1 open, 2 collected, 3 refunded
    uint256 public owed;
    uint256 public claims;
    uint256 seq;

    constructor() {
        _deploy();
        token.mint(address(this), 1e18);
        token.approve(address(escrow), type(uint256).max);
    }

    function fund(uint64 amount, uint32 life) external {
        _open(uint128(1 + (amount % 1e9)), uint64(block.timestamp + 60 + (life % 2 days)));
        token.balanceOf(address(this));
    }

    function fundMany(uint8 n, uint64 amount) external {
        n = uint8(1 + (n % 5));
        ClainovaClaimsV4.Deposit[] memory d = new ClainovaClaimsV4.Deposit[](n);
        for (uint256 i = 0; i < n; i++) {
            bytes32 secret = keccak256(abi.encode("secret", ++seq));
            d[i] = ClainovaClaimsV4.Deposit(bytes32(seq), uint128(1 + ((amount + i) % 1e9)), uint64(block.timestamp + 3600), keccak256(abi.encodePacked(secret)));
            bytes32 id = keccak256(abi.encode(address(this), bytes32(seq)));
            secretOf[id] = secret;
        }
        bytes32[] memory out = escrow.fundMany(d);
        for (uint256 i = 0; i < n; i++) _track(out[i], d[i].amount);
    }

    function claim(uint256 pick) external {
        (bytes32 id, bool found) = _openId(pick);
        if (!found) return;
        (, uint64 expiry,,,,) = escrow.payments(id);
        if (block.timestamp + 1 >= expiry) return;
        uint64 deadline = expiry;
        (bytes memory mine, bytes[] memory att) = _proof(id, ALICE, deadline);
        uint256 amount = _amount(id);
        VM.prank(ALICE);
        escrow.claim(id, deadline, secretOf[id], att, mine);
        state[id] = 2;
        owed -= amount;
        claims++;
    }

    function refund(uint256 pick, bool byOther) external {
        (bytes32 id, bool found) = _openId(pick);
        if (!found) return;
        (, uint64 expiry,,,,) = escrow.payments(id);
        if (block.timestamp < expiry) VM.warp(expiry);
        uint256 amount = _amount(id);
        if (byOther) VM.prank(MALLORY);
        escrow.refund(id);
        state[id] = 3;
        owed -= amount;
    }

    function wait(uint32 secs) external {
        VM.warp(block.timestamp + (secs % 1 days));
    }

    function count() external view returns (uint256) {
        return ids.length;
    }

    function _open(uint128 amount, uint64 expiry) private {
        bytes32 secret = keccak256(abi.encode("secret", ++seq));
        bytes32 id = escrow.fund(bytes32(seq), amount, expiry, keccak256(abi.encodePacked(secret)));
        secretOf[id] = secret;
        _track(id, amount);
    }

    function _track(bytes32 id, uint128 amount) private {
        ids.push(id);
        state[id] = 1;
        owed += amount;
    }

    function _amount(bytes32 id) private view returns (uint256 amount) {
        (,,, amount,,) = escrow.payments(id);
    }

    function _openId(uint256 pick) private view returns (bytes32, bool) {
        uint256 n = ids.length;
        for (uint256 k = 0; k < n; k++) {
            bytes32 id = ids[((pick % n) + k) % n];
            if (state[id] == 1) return (id, true);
        }
        return (bytes32(0), false);
    }

    function escrowAddress() external view returns (address) {
        return address(escrow);
    }

    function tokenAddress() external view returns (address) {
        return address(token);
    }
}

contract ClainovaV4Invariants {
    Handler handler;

    function setUp() public {
        VM.warp(1_800_000_000);
        handler = new Handler();
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    /// The escrow holds exactly what it still owes.
    function invariant_escrowHoldsExactlyTheOpenPayments() public view {
        require(Token(handler.tokenAddress()).balanceOf(handler.escrowAddress()) == handler.owed(), "escrow balance != open payments");
    }

    /// Every payment's on-chain state matches what happened to it, so none was paid twice.
    function invariant_eachPaymentClosesOnce() public view {
        ClainovaClaimsV4 escrow = ClainovaClaimsV4(handler.escrowAddress());
        uint256 n = handler.count();
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = handler.ids(i);
            (,, ClainovaClaimsV4.State s,,,) = escrow.payments(id);
            require(uint8(s) == handler.state(id), "state differs");
        }
    }
}
