// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ClainovaClaimsV5} from "../../contracts/ClainovaClaimsV5.sol";
import {VM, Pqc, FfiPqcVerify, KeyStatus, Token} from "./Pqc.sol";

// The cheatcodes V5 needs beyond Pqc.sol's: native balances.
interface Cheats {
    function deal(address who, uint256 amount) external;
}

Cheats constant CHEATS = Cheats(address(uint160(uint256(keccak256("hevm cheat code")))));

abstract contract Setup5 {
    bytes32 constant VERIFIER = keccak256("clainova verifier seed");
    bytes32 constant GUARDIAN = keccak256("clainova guardian seed");
    bytes32 constant RECIPIENT = keccak256("clainova recipient seed");
    address constant ALICE = address(0xA11CE);
    address constant MALLORY = address(0xBAD);
    address constant BOB = address(0xB0B);
    address constant CAROL = address(0xCA201);
    address constant NATIVE = address(0);

    ClainovaClaimsV5 escrow;
    Token tokenA;
    Token tokenB;
    KeyStatus registry;

    function _deploy() internal {
        VM.etch(address(0x0a01), address(new FfiPqcVerify()).code);
        VM.etch(address(0x0a02), address(new KeyStatus()).code);
        registry = KeyStatus(address(0x0a02));
        tokenA = new Token();
        tokenB = new Token();
        address[] memory assets = new address[](2);
        (assets[0], assets[1]) = (address(tokenA), address(tokenB));
        bytes[] memory keys = new bytes[](1);
        keys[0] = Pqc.key(VERIFIER);
        escrow = new ClainovaClaimsV5(assets, keys, 1, Pqc.key(GUARDIAN));
        registry.set(ALICE, Pqc.key(RECIPIENT));
        registry.set(MALLORY, Pqc.key(keccak256("mallory")));
    }

    /// The recipient's own signature naming `payTo`, and the verifier's attestation, both real.
    function _proof(bytes32 id, address wallet, address payTo, uint64 deadline)
        internal
        view
        returns (bytes memory mine, bytes[] memory att)
    {
        bytes memory a;
        (mine, a) = Pqc.sign2(RECIPIENT, escrow.recipientMessage(id, wallet, payTo, deadline), VERIFIER, escrow.message(id, wallet, deadline));
        att = new bytes[](1);
        att[0] = a;
    }

    /// The public getter returns twelve static values, which decode as the struct.
    function _payment(bytes32 id) internal view returns (ClainovaClaimsV5.Payment memory p) {
        (bool ok, bytes memory r) = address(escrow).staticcall(abi.encodeCall(escrow.payments, (id)));
        require(ok, "payments");
        p = abi.decode(r, (ClainovaClaimsV5.Payment));
    }

    function _asset(uint256 pick) internal view returns (address) {
        pick %= 3;
        return pick == 0 ? NATIVE : pick == 1 ? address(tokenA) : address(tokenB);
    }

    function _balance(address asset, address who) internal view returns (uint256) {
        return asset == NATIVE ? who.balance : Token(asset).balanceOf(who);
    }

    function _deposit(uint256 salt, uint128 amount, uint64 expiry, uint32 vest, bytes32 secret)
        internal
        pure
        returns (ClainovaClaimsV5.Deposit memory)
    {
        return ClainovaClaimsV5.Deposit(bytes32(salt), amount, expiry, vest, keccak256(abi.encodePacked(secret)), keccak256(abi.encode("phone", salt)));
    }

    function _fund(address asset, ClainovaClaimsV5.Deposit memory d) internal returns (bytes32) {
        return escrow.fund{value: asset == NATIVE ? d.amount : 0}(asset, d);
    }

    function _expectedVested(uint256 amount, uint256 vest, uint256 elapsed) internal pure returns (uint256) {
        if (vest == 0 || elapsed >= vest) return amount;
        return (amount * elapsed) / vest;
    }

    function bound(uint256 x, uint256 lo, uint256 hi) internal pure returns (uint256) {
        return lo + (x % (hi - lo + 1));
    }
}

contract ClainovaV5Test is Setup5 {
    uint256 seq;

    function setUp() public {
        VM.warp(1_800_000_000);
        _deploy();
        for (uint256 i = 0; i < 2; i++) {
            Token t = i == 0 ? tokenA : tokenB;
            t.mint(address(this), type(uint192).max);
            t.approve(address(escrow), type(uint256).max);
        }
        CHEATS.deal(address(this), type(uint192).max);
    }

    receive() external payable {}

    function _open(address asset, uint128 amount, uint64 expiry, uint32 vest, bytes32 secret) internal returns (bytes32) {
        return _fund(asset, _deposit(++seq, amount, expiry, vest, secret));
    }

    /// A native stream collected into another address with real signatures, then
    /// withdrawn by a stranger as it vests: the money only ever reaches payTo.
    function test_nativeStreamWithRealSignatures() public {
        bytes32 secret = keccak256("link secret");
        bytes32 id = _open(NATIVE, 1 ether, uint64(block.timestamp + 600), 1000, secret);
        uint64 deadline = uint64(block.timestamp + 300);
        (bytes memory mine, bytes[] memory att) = _proof(id, ALICE, BOB, deadline);
        VM.warp(block.timestamp + 250);
        VM.prank(ALICE);
        escrow.claim(id, deadline, secret, att, mine, BOB);
        require(BOB.balance == 0.25 ether && ALICE.balance == 0, "claim paid what vested, to payTo");
        VM.warp(block.timestamp + 750);
        VM.prank(MALLORY);
        escrow.withdraw(id);
        require(BOB.balance == 1 ether && MALLORY.balance == 0, "withdraw paid payTo");
        require(escrow.held(NATIVE) == 0 && address(escrow).balance == 0, "escrow kept money");
        VM.expectRevert(bytes("Nothing vested yet"));
        escrow.withdraw(id);
    }

    /// A real signature naming one payout address is refused for any other.
    /// forge-config: default.fuzz.runs = 8
    function testFuzz_signatureBoundToPayTo(address elsewhere) public {
        VM.assume(elsewhere != BOB && elsewhere != address(0) && elsewhere != address(escrow));
        bytes32 secret = keccak256("link secret");
        bytes32 id = _open(address(tokenA), 1_000_000, uint64(block.timestamp + 600), 0, secret);
        uint64 deadline = uint64(block.timestamp + 300);
        (bytes memory mine, bytes[] memory att) = _proof(id, ALICE, BOB, deadline);
        VM.prank(ALICE);
        VM.expectRevert(bytes("Invalid recipient signature"));
        escrow.claim(id, deadline, secret, att, mine, elsewhere);
    }

    /// vested() is monotonic in time, never above the amount, equal to the amount from
    /// the end of the vest, and exactly floor(amount * elapsed / vest) before it.
    function testFuzz_vestingArithmetic(uint128 amount, uint32 vest, uint32 t1, uint32 t2, uint8 pick) public {
        amount = uint128(bound(amount, 1, type(uint128).max));
        vest = uint32(bound(vest, 0, 365 days));
        address asset = _asset(pick);
        if (asset == NATIVE) CHEATS.deal(address(this), uint256(amount) + 1 ether);
        else Token(asset).mint(address(this), amount);
        bytes32 id = _open(asset, amount, uint64(block.timestamp + 600), vest, keccak256("s"));
        uint256 a = bound(t1, 0, 2 * uint256(vest) + 10);
        _checkVest(id, amount, vest, a, a + bound(t2, 0, 2 * uint256(vest) + 10));
    }

    function _checkVest(bytes32 id, uint256 amount, uint256 vest, uint256 a, uint256 b) internal {
        uint256 start = _payment(id).vestStart;
        require(start == block.timestamp, "vests from funding");
        require(escrow.vested(id) == _expectedVested(amount, vest, 0), "at the start");
        VM.warp(start + a);
        uint256 v1 = escrow.vested(id);
        require(v1 == _expectedVested(amount, vest, a), "formula at a");
        if (vest > 0 && a < vest) require(v1 < amount || amount * a / vest == amount, "everything before the end");
        VM.warp(start + b);
        uint256 v2 = escrow.vested(id);
        require(v2 == _expectedVested(amount, vest, b), "formula at b");
        require(v1 <= v2, "not monotonic");
        require(v2 <= amount, "above the amount");
        if (b >= vest) require(v2 == amount, "not everything at the end");
        VM.warp(start + vest + 365 days);
        require(escrow.vested(id) == amount, "after the end");
    }

    /// Claim and then any number of withdrawals pay exactly the amount in total, to payTo.
    /// forge-config: default.fuzz.runs = 8
    function testFuzz_claimAndWithdrawPayExactlyTheAmount(uint96 amount, uint32 vest, uint16 claimAt, uint32[4] calldata steps, uint8 pick) public {
        address asset = _asset(pick);
        amount = uint96(bound(amount, 1, type(uint96).max));
        vest = uint32(bound(vest, 1, 365 days));
        uint256 start = block.timestamp;
        bytes32 id = _claimStream(asset, amount, vest, bound(claimAt, 0, 3599));
        for (uint256 i = 0; i < 4; i++) _step(id, asset, amount, bound(steps[i], 0, vest));
        VM.warp(start + uint256(vest) + 1);
        if (escrow.vested(id) > _payment(id).paid) escrow.withdraw(id);
        require(_balance(asset, CAROL) == amount, "paid exactly the amount");
        require(escrow.held(asset) == 0 && _balance(asset, address(escrow)) == 0, "escrow kept money");
        require(_balance(asset, MALLORY) == 0 && _balance(asset, ALICE) == 0, "someone else got something");
    }

    function _claimStream(address asset, uint96 amount, uint32 vest, uint256 delay) internal returns (bytes32 id) {
        bytes32 secret = keccak256("link secret");
        uint64 deadline = uint64(block.timestamp + 3600);
        id = _open(asset, amount, deadline, vest, secret);
        (bytes memory mine, bytes[] memory att) = _proof(id, ALICE, CAROL, deadline);
        VM.warp(block.timestamp + delay);
        VM.prank(ALICE);
        escrow.claim(id, deadline, secret, att, mine, CAROL);
        require(_balance(asset, CAROL) == escrow.vested(id), "claim paid what vested");
    }

    function _step(bytes32 id, address asset, uint256 amount, uint256 dt) internal {
        VM.warp(block.timestamp + dt);
        if (escrow.vested(id) == _payment(id).paid) {
            VM.expectRevert(bytes("Nothing vested yet"));
            escrow.withdraw(id);
        } else {
            VM.prank(MALLORY);
            escrow.withdraw(id);
        }
        require(_balance(asset, CAROL) == escrow.vested(id), "payTo has exactly what vested");
        require(escrow.held(asset) == amount - _payment(id).paid, "held");
    }

    /// Refunds split exactly in every asset: the sender's share plus the tip is the
    /// whole payment, the tip is 0.5% with no cap, and the sender never tips itself.
    function testFuzz_refundSplit(uint128 amount, uint32 late, bool byOther, uint8 pick, uint32 vest) public {
        address asset = _asset(pick);
        amount = uint128(bound(amount, 1, 1e30));
        uint64 expiry = uint64(block.timestamp + 600);
        bytes32 id = _open(asset, amount, expiry, uint32(bound(vest, 0, 365 days)), keccak256("s"));
        VM.warp(expiry + uint256(late) % 30 days);
        uint256 before = _balance(asset, address(this));
        uint256 tip = byOther ? (uint256(amount) * 50) / 10000 : 0;
        if (byOther) VM.prank(MALLORY);
        escrow.refund(id);
        require(_balance(asset, address(this)) - before == amount - tip, "sender share");
        require(_balance(asset, MALLORY) == tip, "tip");
        require(escrow.held(asset) == 0 && _balance(asset, address(escrow)) == 0, "escrow kept money");
        VM.expectRevert(bytes("Refund unavailable"));
        escrow.refund(id);
    }

    /// Native funding needs exactly the amount attached; a token funding needs none.
    function testFuzz_wrongQorRefused(uint128 amount, uint128 value, bool token) public {
        amount = uint128(bound(amount, 1, 1e30));
        value = uint128(bound(value, 0, 2e30));
        if (token) VM.assume(value != 0);
        else VM.assume(value != amount);
        ClainovaClaimsV5.Deposit memory d = _deposit(++seq, amount, uint64(block.timestamp + 600), 0, keccak256("s"));
        VM.expectRevert(bytes("Wrong QOR amount"));
        escrow.fund{value: value}(token ? address(tokenA) : NATIVE, d);
    }

    /// fundSent books only QOR that arrived without being booked, never the held QOR.
    function testFuzz_fundSentBooksOnlyUnbooked(uint96 held, uint96 stray, uint96 ask) public {
        held = uint96(bound(held, 1, type(uint96).max));
        ask = uint96(bound(ask, 1, type(uint96).max));
        _open(NATIVE, held, uint64(block.timestamp + 600), 0, keccak256("s"));
        CHEATS.deal(address(escrow), address(escrow).balance + stray);
        ClainovaClaimsV5.Deposit memory d = _deposit(++seq, ask, uint64(block.timestamp + 600), 0, keccak256("t"));
        if (ask > stray) {
            VM.expectRevert(bytes("Send the QOR first"));
            escrow.fundSent(d);
            require(escrow.held(NATIVE) == held, "held changed");
        } else {
            escrow.fundSent(d);
            require(escrow.held(NATIVE) == uint256(held) + ask, "not booked");
            require(address(escrow).balance - escrow.held(NATIVE) == stray - ask, "unbooked QOR");
        }
    }
}

/// Random sequences of funding in three assets (one native), batches, bank sends and
/// fundSent, claims with real signatures into several payout addresses, withdrawals
/// by anyone, refunds and time passing. Every handler action succeeds or is skipped.
contract Handler5 is Setup5 {
    bytes32[] public ids;
    mapping(bytes32 => bytes32) secretOf;
    mapping(bytes32 => uint8) public seen; // the state last observed
    mapping(address => uint256) public owed; // ghost: funded minus everything paid out, per asset
    uint256 public unbooked; // native QOR sent without a call and not yet booked
    uint256 public badTransitions;
    uint256[8] public calls;
    uint256 seq;

    constructor() {
        _deploy();
        for (uint256 i = 0; i < 2; i++) {
            Token t = i == 0 ? tokenA : tokenB;
            t.mint(address(this), type(uint192).max);
            t.approve(address(escrow), type(uint256).max);
        }
        CHEATS.deal(address(this), type(uint192).max);
    }

    receive() external payable {}

    function escrowAddress() external view returns (address) {
        return address(escrow);
    }

    function assetAt(uint256 i) external view returns (address) {
        return _asset(i);
    }

    function payment(bytes32 id) external view returns (ClainovaClaimsV5.Payment memory) {
        return _payment(id);
    }

    function count() external view returns (uint256) {
        return ids.length;
    }

    function fund(uint8 pick, uint96 amount, uint32 life, uint32 vest, bool stream) external {
        address asset = _asset(pick);
        ClainovaClaimsV5.Deposit memory d = _next(amount, life, vest, stream);
        bytes32 id = _fund(asset, d);
        _track(id, asset, d.amount);
        calls[0]++;
        _sync();
    }

    function fundMany(uint8 pick, uint8 n, uint96 amount, uint32 vest) external {
        address asset = _asset(pick);
        n = uint8(1 + (n % 5));
        ClainovaClaimsV5.Deposit[] memory d = new ClainovaClaimsV5.Deposit[](n);
        uint256 total;
        for (uint256 i = 0; i < n; i++) {
            d[i] = _next(uint96(uint256(amount) + i * 7919), uint32(i * 3600), uint32(vest + i * 101), i % 2 == 0);
            total += d[i].amount;
        }
        bytes32[] memory out = escrow.fundMany{value: asset == NATIVE ? total : 0}(asset, d);
        for (uint256 i = 0; i < n; i++) _track(out[i], asset, d[i].amount);
        calls[1]++;
        _sync();
    }

    /// QOR arriving without a call, as a bank send does.
    function bankSend(uint64 amount) external {
        uint256 v = 1 + (uint256(amount) % 1e24);
        CHEATS.deal(address(escrow), address(escrow).balance + v);
        unbooked += v;
        calls[2]++;
    }

    function fundSent(uint96 amount, uint32 life, uint32 vest, bool stream) external {
        if (unbooked == 0) return;
        ClainovaClaimsV5.Deposit memory d = _next(amount, life, vest, stream);
        d.amount = uint128(1 + (uint256(d.amount) % unbooked));
        bytes32 id = escrow.fundSent(d);
        unbooked -= d.amount;
        _track(id, NATIVE, d.amount);
        calls[3]++;
        _sync();
    }

    function claim(uint256 pick, uint8 to) external {
        (bytes32 id, bool found) = _find(pick, 1, CLAIMABLE);
        if (!found) return;
        ClainovaClaimsV5.Payment memory p = _payment(id);
        address payTo = to % 3 == 0 ? ALICE : to % 3 == 1 ? BOB : CAROL;
        (bytes memory mine, bytes[] memory att) = _proof(id, ALICE, payTo, p.expiry);
        uint256 before = _balance(p.asset, payTo);
        VM.prank(ALICE);
        escrow.claim(id, p.expiry, secretOf[id], att, mine, payTo);
        owed[p.asset] -= _balance(p.asset, payTo) - before;
        calls[4]++;
        _sync();
    }

    function withdraw(uint256 pick, address caller) external {
        (bytes32 id, bool found) = _find(pick, 2, WITHDRAWABLE);
        if (!found) return;
        ClainovaClaimsV5.Payment memory p = _payment(id);
        uint256 before = _balance(p.asset, p.payTo);
        VM.prank(caller);
        escrow.withdraw(id);
        owed[p.asset] -= _balance(p.asset, p.payTo) - before;
        calls[5]++;
        _sync();
    }

    function refund(uint256 pick, bool byOther) external {
        // An expired payment if there is one; otherwise wait for one to expire.
        (bytes32 id, bool found) = _find(pick, 1, EXPIRED);
        if (!found) (id, found) = _find(pick, 1, ANY);
        if (!found) return;
        ClainovaClaimsV5.Payment memory p = _payment(id);
        if (block.timestamp < p.expiry) VM.warp(p.expiry);
        if (byOther) VM.prank(MALLORY);
        escrow.refund(id);
        owed[p.asset] -= p.amount;
        calls[6]++;
        _sync();
    }

    function wait(uint32 secs) external {
        VM.warp(block.timestamp + (secs % 12 hours));
        calls[7]++;
    }

    function _next(uint96 amount, uint32 life, uint32 vest, bool stream) private returns (ClainovaClaimsV5.Deposit memory) {
        bytes32 secret = keccak256(abi.encode("secret", ++seq));
        secretOf[keccak256(abi.encode(address(this), bytes32(seq)))] = secret;
        return _deposit(seq, uint128(1 + (uint256(amount) % 1e24)), uint64(block.timestamp + 60 + (life % 2 days)), stream ? uint32(1 + (vest % 3 days)) : 0, secret);
    }

    function _track(bytes32 id, address asset, uint256 amount) private {
        ids.push(id);
        seen[id] = 1;
        owed[asset] += amount;
    }

    /// Records every state change; only Funded -> Collected and Funded -> Refunded are allowed.
    function _sync() private {
        for (uint256 i = 0; i < ids.length; i++) {
            uint8 s = uint8(_payment(ids[i]).state);
            uint8 was = seen[ids[i]];
            if (s != was) {
                if (!(was == 1 && (s == 2 || s == 3))) badTransitions++;
                seen[ids[i]] = s;
            }
        }
    }

    uint8 constant ANY = 0;
    uint8 constant CLAIMABLE = 1;
    uint8 constant WITHDRAWABLE = 2;
    uint8 constant EXPIRED = 3;

    function _find(uint256 pick, uint8 state, uint8 want) private view returns (bytes32, bool) {
        uint256 n = ids.length;
        for (uint256 k = 0; k < n; k++) {
            bytes32 id = ids[((pick % n) + k) % n];
            if (seen[id] != state) continue;
            if (want == ANY) return (id, true);
            ClainovaClaimsV5.Payment memory p = _payment(id);
            if (want == CLAIMABLE && block.timestamp + 1 < p.expiry) return (id, true);
            if (want == WITHDRAWABLE && escrow.vested(id) > p.paid) return (id, true);
            if (want == EXPIRED && block.timestamp >= p.expiry) return (id, true);
        }
        return (bytes32(0), false);
    }
}

contract ClainovaV5Invariants {
    struct FuzzSelector {
        address addr;
        bytes4[] selectors;
    }

    Handler5 handler;

    function setUp() public {
        VM.warp(1_800_000_000);
        handler = new Handler5();
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    function targetSelectors() public view returns (FuzzSelector[] memory s) {
        bytes4[] memory f = new bytes4[](8);
        f[0] = Handler5.fund.selector;
        f[1] = Handler5.fundMany.selector;
        f[2] = Handler5.bankSend.selector;
        f[3] = Handler5.fundSent.selector;
        f[4] = Handler5.claim.selector;
        f[5] = Handler5.withdraw.selector;
        f[6] = Handler5.refund.selector;
        f[7] = Handler5.wait.selector;
        s = new FuzzSelector[](1);
        s[0] = FuzzSelector(address(handler), f);
    }

    /// For native QOR and both tokens: the escrow's balance covers held[asset];
    /// held[asset] is the sum of (amount - paid) over open and collected payments and
    /// matches the handler's own ghost count; nothing is paid before collection or
    /// beyond its amount; and every state moved one way only.
    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 30
    function invariant_accounting() public view {
        ClainovaClaimsV5 escrow = ClainovaClaimsV5(handler.escrowAddress());
        uint256[3] memory sums;
        uint256 n = handler.count();
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = handler.ids(i);
            ClainovaClaimsV5.Payment memory p = handler.payment(id);
            require(p.paid <= p.amount, "paid above the amount");
            require(uint8(p.state) == handler.seen(id), "state differs from what was observed");
            if (p.state == ClainovaClaimsV5.State.Funded) require(p.paid == 0, "paid before collection");
            if (p.state == ClainovaClaimsV5.State.Funded || p.state == ClainovaClaimsV5.State.Collected) {
                uint256 k = p.asset == address(0) ? 0 : p.asset == handler.assetAt(1) ? 1 : 2;
                sums[k] += p.amount - p.paid;
            }
        }
        require(handler.badTransitions() == 0, "a state went backwards");
        for (uint256 k = 0; k < 3; k++) {
            address asset = handler.assetAt(k);
            uint256 held = escrow.held(asset);
            uint256 balance = asset == address(0) ? address(escrow).balance : Token(asset).balanceOf(address(escrow));
            require(balance >= held, "balance below held");
            require(held == sums[k], "held != sum owed");
            require(held == handler.owed(asset), "held != ghost");
            require(balance == held + (asset == address(0) ? handler.unbooked() : 0), "balance != held + unbooked");
        }
    }

    /// Every handler action, claims and withdrawals included, in a fixed order, with the
    /// invariant checked after each: the random campaign above reaches the same code.
    function test_handlerSequenceKeepsTheInvariant() public {
        for (uint8 a = 0; a < 3; a++) {
            handler.fund(a, 1e18 + a, 7200, 1000, true);
            invariant_accounting();
            handler.fund(a, 5e6, 7200, 0, false);
            invariant_accounting();
            handler.fundMany(a, 3, 777, 5000);
            invariant_accounting();
        }
        handler.bankSend(3e18);
        invariant_accounting();
        handler.fundSent(1e18, 7200, 2000, true);
        invariant_accounting();
        for (uint256 i = 0; i < 6; i++) {
            handler.claim(i * 3, uint8(i));
            invariant_accounting();
        }
        for (uint256 i = 0; i < 4; i++) {
            handler.wait(400);
            handler.withdraw(i, address(uint160(0xC0FFEE + i)));
            invariant_accounting();
        }
        handler.refund(1, true);
        invariant_accounting();
        handler.refund(2, false);
        invariant_accounting();
        for (uint256 i = 0; i < 8; i++) require(handler.calls(i) > 0, "an action never ran");
        require(handler.calls(4) == 6 && handler.calls(5) == 4, "claims and withdrawals ran");
    }

    /// Prints how often each action ran in the last run (forge test -vv).
    function afterInvariant() public view {
        string[8] memory names = ["fund", "fundMany", "bankSend", "fundSent", "claim", "withdraw", "refund", "wait"];
        for (uint256 i = 0; i < 8; i++) {
            (bool ok, ) = address(0x000000000000000000636F6e736F6c652e6c6f67).staticcall(
                abi.encodeWithSignature("log(string,uint256)", names[i], handler.calls(i))
            );
            ok;
        }
    }
}
