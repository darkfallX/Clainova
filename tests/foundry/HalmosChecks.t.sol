// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// Symbolic checks for Halmos (a16z): every check_ function is proved for ALL
// inputs within the stated assumptions, not sampled like a fuzz test. Forge
// ignores check_ functions; run them with:
//   halmos --contract HalmosChecks
// The ML-DSA-87 precompiles are stubbed here (0x0a01 accepts, 0x0a02 reports one
// key): these checks are about money and limits, which the real signature
// checks only ever narrow further.

import "../../contracts/ClainovaClaimsV5.sol";
import "../../contracts/ClainovaPocket.sol";

interface HVm {
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
    function assume(bool condition) external pure;
    function deal(address account, uint256 amount) external;
    function etch(address target, bytes calldata code) external;
}

contract HToken {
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

contract HVerifyYes {
    function pqcVerify(bytes calldata, bytes calldata, bytes calldata) external pure returns (bool) {
        return true;
    }
}

contract HKeys {
    function pqcKeyStatus(address) external pure returns (bool, uint8, bytes memory, bool) {
        bytes memory key = new bytes(2592);
        key[0] = 0x07;
        return (true, 1, key, true);
    }
}

contract HalmosChecks {
    HVm constant VM = HVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    HToken token;
    ClainovaClaimsV5 escrow;

    function setUp() public {
        token = new HToken();
        address[] memory assets = new address[](1);
        assets[0] = address(token);
        bytes[] memory keys = new bytes[](1);
        keys[0] = _key(0x01);
        escrow = new ClainovaClaimsV5(assets, keys, 1, _key(0x02));
    }

    function _key(bytes1 first) internal pure returns (bytes memory key) {
        key = new bytes(2592);
        key[0] = first;
    }

    function _deposit(uint128 amount, uint32 vest) internal view returns (ClainovaClaimsV5.Deposit memory) {
        return ClainovaClaimsV5.Deposit(bytes32(uint256(1)), amount, uint64(block.timestamp + 1 days), vest, bytes32(uint256(2)), bytes32(uint256(3)));
    }

    function _fund(uint128 amount, uint32 vest) internal returns (bytes32) {
        token.mint(address(this), amount);
        token.approve(address(escrow), amount);
        return escrow.fund(address(token), _deposit(amount, vest));
    }

    /// A stream never pays out more than its amount, never goes backwards, and
    /// is complete once its time has passed.
    function check_vested_is_monotonic_and_bounded(uint128 amount, uint32 vest, uint32 d1, uint32 d2) public {
        VM.assume(amount > 0 && vest <= 365 days && d1 <= d2);
        bytes32 id = _fund(amount, vest);
        uint256 start = block.timestamp;
        VM.warp(start + d1);
        uint256 first = escrow.vested(id);
        VM.warp(start + d2);
        uint256 second = escrow.vested(id);
        assert(first <= second);
        assert(second <= amount);
        if (d2 >= vest) assert(second == amount);
    }

    /// A refund by anyone returns every unit: the sender gets the amount less a
    /// tip of at most 0.5%, the caller the tip, and the escrow keeps nothing.
    function check_refund_conserves_every_unit(uint128 amount, address caller) public {
        VM.assume(amount > 0 && caller != address(0) && caller != address(this) && caller != address(escrow) && caller != address(token));
        bytes32 id = _fund(amount, 0);
        VM.warp(block.timestamp + 1 days);
        VM.prank(caller);
        escrow.refund(id);
        assert(token.balanceOf(address(this)) + token.balanceOf(caller) == amount);
        assert(token.balanceOf(caller) <= uint256(amount) / 200);
        assert(escrow.held(address(token)) == 0);
        assert(token.balanceOf(address(escrow)) == 0);
    }

    /// Native QOR: fundSent books only QOR that is there and not yet owed.
    function check_fundSent_books_only_unbooked_qor(uint128 sent, uint128 asked) public {
        VM.assume(asked > 0);
        VM.deal(address(escrow), sent);
        try escrow.fundSent(_deposit(asked, 0)) {
            assert(asked <= sent);
            assert(escrow.held(address(0)) == asked);
        } catch {
            assert(asked > sent);
        }
        assert(address(escrow).balance >= escrow.held(address(0)));
    }

    /// A Pocket never sends more in one day than its daily limit, whatever the
    /// two amounts asked for, even with every signature accepted.
    function check_pocket_never_exceeds_daily_limit(uint128 limit, uint128 a, uint128 b) public {
        VM.etch(address(0x0a01), address(new HVerifyYes()).code);
        VM.etch(address(0x0a02), address(new HKeys()).code);
        ClainovaPocketFactory factory = new ClainovaPocketFactory(IPocketToken(address(token)));
        address pocket = factory.create(keccak256(_key(0x09)), limit);
        token.mint(pocket, type(uint128).max);
        address to = address(0xBEEF);
        bytes memory sig = new bytes(4627);
        uint64 deadline = uint64(block.timestamp + 1 hours);
        try ClainovaPocket(pocket).send(to, a, deadline, sig) {} catch {}
        try ClainovaPocket(pocket).send(to, b, deadline, sig) {} catch {}
        assert(token.balanceOf(to) <= limit);
    }
}
