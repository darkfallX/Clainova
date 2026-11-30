// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IToken {
    function transfer(address recipient, uint256 amount) external returns (bool);
    function transferFrom(address owner, address recipient, uint256 amount) external returns (bool);
}
interface IVerify {
    function pqcVerify(bytes calldata key, bytes calldata signature, bytes calldata message) external view returns (bool);
}
interface IKeyStatus {
    function pqcKeyStatus(address account) external view returns (bool, uint8, bytes memory, bool);
}

/// @title ClainovaClaimsV5
/// @notice Pay someone by phone number before they have a wallet. V5 keeps every V4 rule
///         (link secret, the recipient's own ML-DSA-87 signature, k-of-n ML-DSA-87
///         verifiers, an offline guardian that can never move funds, refund tips) and adds:
///         1. Several assets: native QOR (asset 0) and up to four ERC-20 tokens fixed at
///            deployment (on Diana: fUSD, fETH, fBTC). Each asset is accounted for apart.
///         2. Streams: a payment may vest linearly from the moment it is funded, for up to
///            a year. The recipient collects what has vested; the rest can be withdrawn by
///            anyone, to the recipient's chosen address, as it vests.
///         3. A salted phone commitment: keccak256 of the number and a secret salt is stored
///            with the payment and bound into every verifier attestation, so an attestation
///            is a signed statement about that number. The number never appears on chain.
///         4. A payout address: the recipient may collect into another address they name in
///            their own signature, such as a ClainovaPocket with a daily limit.
/// @dev Security notes:
///      - `held[asset]` is what the escrow owes in that asset: funded minus paid out and
///        refunded. The escrow's balance of each asset never falls below it.
///      - Native QOR can be funded with msg.value, or booked from QOR sent to this
///        address earlier in the same transaction (`fundSent`). A native QoreChain
///        transaction is atomic, so a bank send and a cross-VM call to `fundSent` in one
///        hybrid-signed transaction cannot be split. QOR sent here any other way is
///        unbooked, and the next `fundSent` books it for its caller.
///      - Guardian, attestation and recipient messages bind a domain, the chain and this
///        contract; guardian messages also a nonce that increments, so each works once.
///      - Once collected, a stream can't be cancelled: the sender's refund right ends at
///        collection, as in V4.
contract ClainovaClaimsV5 {
    enum State { Missing, Funded, Collected, Refunded }
    struct Payment {
        address sender;
        uint64 expiry;
        State state;
        uint128 amount;
        uint128 paid;
        address recipient;
        uint64 vestStart;
        uint32 vestSeconds;
        address payTo;
        address asset;
        bytes32 secretCommit;
        bytes32 phoneCommit;
    }
    struct Deposit {
        bytes32 salt;
        uint128 amount;
        uint64 expiry;
        uint32 vestSeconds;
        bytes32 secretCommit;
        bytes32 phoneCommit;
    }

    mapping(bytes32 => Payment) public payments;
    /// @notice What the escrow owes in each asset (address(0) is native QOR).
    mapping(address => uint256) public held;
    /// @notice The ERC-20 tokens this escrow accepts, fixed at deployment.
    mapping(address => bool) public isAsset;
    address[] private assetList;
    bytes[] private verifierKeys;
    uint8 public threshold;
    bytes public guardianKey;
    uint64 public guardianNonce;
    bool public frozen;

    bytes32 public constant DOMAIN = keccak256("Clainova/collect/v5");
    string public constant NATIVE_CHAIN = "qorechain-diana";
    bytes32 public constant ROTATE = keccak256("Clainova/rotate-verifiers/v5");
    bytes32 public constant FREEZE = keccak256("Clainova/freeze-claims/v5");
    uint256 public constant MAX_PERIOD = 30 days;
    uint256 public constant MAX_VEST = 365 days;
    uint256 public constant MAX_ASSETS = 4;
    uint256 public constant MAX_VERIFIERS = 3;
    uint256 public constant MAX_BATCH = 50;
    /// @notice A third party who returns an expired payment keeps 0.5% of it. Assets have
    ///         different units, so V5 has no fixed cap; 0.5% is the most it can be.
    uint256 public constant REFUND_TIP_BPS = 50;
    uint256 private constant KEY = 2592;
    uint256 private constant SIGNATURE = 4627;
    IVerify private constant PQ = IVerify(address(0x0a01));
    IKeyStatus private constant REGISTRY = IKeyStatus(address(0x0a02));
    uint256 private unlocked = 1;

    event Funded(bytes32 indexed id, address indexed sender, address indexed asset, uint128 amount, uint64 expiry, uint32 vestSeconds);
    event Collected(bytes32 indexed id, address indexed recipient, address payTo, uint256 paid);
    event Withdrawn(bytes32 indexed id, address indexed payTo, uint256 paid);
    event Redirected(bytes32 indexed id, address indexed payTo);
    event Refunded(bytes32 indexed id, address indexed sender, address indexed caller, uint256 tip);
    event VerifiersRotated(uint64 indexed nonce, uint8 threshold, bytes32 keysHash);
    event ClaimsFrozen(uint64 indexed nonce);

    modifier nonReentrant() {
        require(unlocked == 1, "Reentrant call");
        unlocked = 2;
        _;
        unlocked = 1;
    }

    constructor(address[] memory accepted, bytes[] memory keys, uint8 k, bytes memory guardian) {
        require(accepted.length > 0 && accepted.length <= MAX_ASSETS && _validKey(guardian), "Invalid configuration");
        for (uint256 i = 0; i < accepted.length; i++) {
            require(accepted[i].code.length > 0 && !isAsset[accepted[i]], "Invalid configuration");
            isAsset[accepted[i]] = true;
            assetList.push(accepted[i]);
        }
        guardianKey = guardian;
        _setVerifiers(keys, k);
    }

    function assets() external view returns (address[] memory) {
        return assetList;
    }

    // ---------------------------------------------------------------- funding

    /// @notice Fund one payment in `asset`: an accepted token (approved first), or native
    ///         QOR as address(0) with exactly `amount` attached.
    function fund(address asset, Deposit calldata d) external payable nonReentrant returns (bytes32 id) {
        id = _open(asset, d);
        _take(asset, d.amount);
    }

    /// @notice Fund up to 50 payments in one asset with one transfer.
    function fundMany(address asset, Deposit[] calldata deposits) external payable nonReentrant returns (bytes32[] memory ids) {
        require(deposits.length > 0 && deposits.length <= MAX_BATCH, "Invalid batch");
        ids = new bytes32[](deposits.length);
        uint256 total;
        for (uint256 i = 0; i < deposits.length; i++) {
            ids[i] = _open(asset, deposits[i]);
            total += deposits[i].amount;
        }
        _take(asset, total);
    }

    /// @notice Fund a native QOR payment from QOR already sent to this address and not yet
    ///         booked: a bank send followed by this call, in one native transaction.
    function fundSent(Deposit calldata d) external nonReentrant returns (bytes32 id) {
        require(address(this).balance - held[address(0)] >= d.amount, "Send the QOR first");
        id = _open(address(0), d);
        held[address(0)] += d.amount;
    }

    function _open(address asset, Deposit calldata d) private returns (bytes32 id) {
        require(asset == address(0) || isAsset[asset], "Asset not accepted");
        require(
            d.amount > 0 && d.expiry > block.timestamp && d.expiry <= block.timestamp + MAX_PERIOD &&
                d.vestSeconds <= MAX_VEST && d.secretCommit != bytes32(0) && d.phoneCommit != bytes32(0),
            "Invalid payment"
        );
        id = keccak256(abi.encode(msg.sender, d.salt));
        require(payments[id].state == State.Missing, "Duplicate payment");
        payments[id] = Payment({
            sender: msg.sender,
            expiry: d.expiry,
            state: State.Funded,
            amount: d.amount,
            paid: 0,
            recipient: address(0),
            vestStart: uint64(block.timestamp),
            vestSeconds: d.vestSeconds,
            payTo: address(0),
            asset: asset,
            secretCommit: d.secretCommit,
            phoneCommit: d.phoneCommit
        });
        emit Funded(id, msg.sender, asset, d.amount, d.expiry, d.vestSeconds);
    }

    function _take(address asset, uint256 total) private {
        if (asset == address(0)) {
            require(msg.value == total, "Wrong QOR amount");
        } else {
            require(msg.value == 0, "Wrong QOR amount");
            _token(asset, abi.encodeCall(IToken.transferFrom, (msg.sender, address(this), total)), "Deposit failed");
        }
        held[asset] += total;
    }

    // ---------------------------------------------------------------- claiming

    /// @notice What has vested of `id` so far: everything for a lump sum.
    function vested(bytes32 id) external view returns (uint256) {
        return _vested(payments[id]);
    }

    function _vested(Payment storage p) private view returns (uint256) {
        if (p.vestSeconds == 0) return p.amount;
        uint256 elapsed = block.timestamp - p.vestStart;
        if (elapsed >= p.vestSeconds) return p.amount;
        return (uint256(p.amount) * elapsed) / p.vestSeconds;
    }

    /// @notice The exact bytes each verifier signs: the payment, the verified wallet, a
    ///         deadline, and the phone commitment the verifier checked the number against.
    function message(bytes32 id, address wallet, uint64 deadline) public view returns (bytes memory) {
        return abi.encode(DOMAIN, block.chainid, address(this), id, wallet, deadline, payments[id].phoneCommit);
    }

    /// @notice The exact bytes the recipient's own ML-DSA-87 key signs, in QoreSign's
    ///         message format, naming the payment, the wallet, where the money goes and when
    ///         the signature expires.
    function recipientMessage(bytes32 id, address wallet, address payTo, uint64 deadline) public view returns (bytes memory) {
        return abi.encodePacked(
            "qorechain-msg-v1|",
            NATIVE_CHAIN,
            "|Clainova: collect payment ",
            _hex(abi.encodePacked(id)),
            " as ",
            _hex(abi.encodePacked(wallet)),
            " into ",
            _hex(abi.encodePacked(payTo)),
            " before ",
            _decimal(deadline),
            " (contract ",
            _hex(abi.encodePacked(address(this))),
            ", chain ",
            _decimal(block.chainid),
            ")"
        );
    }

    /// @notice Collect a funded payment into `payTo`, receiving what has vested so far.
    function claim(
        bytes32 id,
        uint64 deadline,
        bytes32 secret,
        bytes[] calldata attestations,
        bytes calldata recipientSignature,
        address payTo
    ) external nonReentrant {
        require(!frozen, "Claims frozen");
        Payment storage p = payments[id];
        require(p.state == State.Funded, "Payment closed");
        require(block.timestamp < deadline && deadline <= p.expiry, "Signature expired");
        require(keccak256(abi.encodePacked(secret)) == p.secretCommit, "Wrong link secret");
        require(payTo != address(0) && payTo != address(this), "Invalid payout address");
        _recipientSigned(recipientMessage(id, msg.sender, payTo, deadline), recipientSignature);
        require(_attested(attestations, message(id, msg.sender, deadline)), "Invalid attestation");
        p.state = State.Collected;
        p.recipient = msg.sender;
        p.payTo = payTo;
        uint256 amount = _release(p);
        emit Collected(id, msg.sender, payTo, amount);
    }

    /// @notice Pay out whatever more has vested of a collected stream, to its payout address.
    ///         Anyone may call it; the money only ever goes to `payTo`.
    function withdraw(bytes32 id) external nonReentrant {
        Payment storage p = payments[id];
        require(p.state == State.Collected, "Not collected");
        uint256 amount = _release(p);
        require(amount > 0, "Nothing vested yet");
        emit Withdrawn(id, p.payTo, amount);
    }

    /// @notice The recipient's own wallet may send a stream's future payouts somewhere
    ///         else, for example when the first address can't receive the asset. A claim
    ///         made before anything vested never tested that address, so without this a
    ///         stream could stay stuck with nobody able to move it.
    function redirect(bytes32 id, address payTo) external nonReentrant {
        Payment storage p = payments[id];
        require(p.state == State.Collected && msg.sender == p.recipient, "Only the recipient");
        require(payTo != address(0) && payTo != address(this), "Invalid payout address");
        p.payTo = payTo;
        emit Redirected(id, payTo);
    }

    function _release(Payment storage p) private returns (uint256 amount) {
        amount = _vested(p) - p.paid;
        if (amount == 0) return 0;
        p.paid += uint128(amount);
        held[p.asset] -= amount;
        _send(p.asset, p.payTo, amount, "Payout failed");
    }

    function _recipientSigned(bytes memory signed, bytes calldata signature) private view {
        (bool active, uint8 algorithm, bytes memory key, bool proven) = REGISTRY.pqcKeyStatus(msg.sender);
        require(active && algorithm == 1 && proven, "Register a possession-proven ML-DSA key");
        require(signature.length == SIGNATURE && PQ.pqcVerify(key, signature, signed), "Invalid recipient signature");
    }

    function _attested(bytes[] calldata attestations, bytes memory signed) private view returns (bool) {
        uint256 n = verifierKeys.length;
        if (attestations.length != n) return false;
        uint256 valid;
        for (uint256 i = 0; i < n; i++) {
            bytes calldata sig = attestations[i];
            if (sig.length == SIGNATURE && PQ.pqcVerify(verifierKeys[i], sig, signed)) valid++;
        }
        return valid >= threshold;
    }

    // ---------------------------------------------------------------- refunds

    /// @notice After expiry, anyone may return an uncollected payment to its sender. A
    ///         caller other than the sender keeps 0.5% of it for doing so.
    function refund(bytes32 id) external nonReentrant {
        Payment storage p = payments[id];
        require(p.state == State.Funded && block.timestamp >= p.expiry, "Refund unavailable");
        p.state = State.Refunded;
        held[p.asset] -= p.amount;
        uint256 tip = msg.sender == p.sender ? 0 : (uint256(p.amount) * REFUND_TIP_BPS) / 10000;
        if (tip > 0) _send(p.asset, msg.sender, tip, "Tip failed");
        _send(p.asset, p.sender, p.amount - tip, "Refund failed");
        emit Refunded(id, p.sender, msg.sender, tip);
    }

    // ---------------------------------------------------------------- guardian

    function verifierCount() external view returns (uint256) {
        return verifierKeys.length;
    }

    function verifierKey(uint256 index) external view returns (bytes memory) {
        return verifierKeys[index];
    }

    function rotateMessage(bytes[] calldata keys, uint8 k, uint64 nonce) public view returns (bytes memory) {
        return abi.encode(ROTATE, block.chainid, address(this), nonce, k, keccak256(abi.encode(keys)));
    }

    function freezeMessage(uint64 nonce) public view returns (bytes memory) {
        return abi.encode(FREEZE, block.chainid, address(this), nonce);
    }

    function rotateVerifiers(bytes[] calldata keys, uint8 k, uint64 nonce, bytes calldata signature) external nonReentrant {
        _guardian(signature, rotateMessage(keys, k, nonce), nonce);
        _setVerifiers(keys, k);
        frozen = false;
        emit VerifiersRotated(nonce, k, keccak256(abi.encode(keys)));
    }

    function freeze(uint64 nonce, bytes calldata signature) external nonReentrant {
        _guardian(signature, freezeMessage(nonce), nonce);
        frozen = true;
        emit ClaimsFrozen(nonce);
    }

    function _guardian(bytes calldata signature, bytes memory signed, uint64 nonce) private {
        require(nonce == guardianNonce, "Stale nonce");
        require(signature.length == SIGNATURE && PQ.pqcVerify(guardianKey, signature, signed), "Invalid guardian signature");
        guardianNonce = nonce + 1;
    }

    function _setVerifiers(bytes[] memory keys, uint8 k) private {
        require(keys.length > 0 && keys.length <= MAX_VERIFIERS && k > 0 && k <= keys.length, "Invalid verifiers");
        bytes32 guardianHash = keccak256(guardianKey);
        for (uint256 i = 0; i < keys.length; i++) {
            require(_validKey(keys[i]) && keccak256(keys[i]) != guardianHash, "Invalid verifiers");
            for (uint256 j = 0; j < i; j++) require(keccak256(keys[i]) != keccak256(keys[j]), "Invalid verifiers");
        }
        delete verifierKeys;
        for (uint256 i = 0; i < keys.length; i++) verifierKeys.push(keys[i]);
        threshold = k;
    }

    function _validKey(bytes memory key) private pure returns (bool) {
        return key.length == KEY && keccak256(key) != keccak256(new bytes(KEY));
    }

    // ---------------------------------------------------------------- transfers

    function _send(address asset, address to, uint256 amount, string memory reason) private {
        if (asset == address(0)) {
            (bool ok, ) = to.call{value: amount}("");
            require(ok, reason);
        } else {
            _token(asset, abi.encodeCall(IToken.transfer, (to, amount)), reason);
        }
    }

    /// @dev Token call that checks success and the return value. Empty return data is
    ///      accepted for tokens that do not return a bool.
    function _token(address asset, bytes memory data, string memory reason) private {
        (bool ok, bytes memory result) = asset.call(data);
        require(ok && (result.length == 0 || (result.length == 32 && abi.decode(result, (bool)))), reason);
    }

    function _hex(bytes memory data) private pure returns (bytes memory out) {
        bytes16 digits = "0123456789abcdef";
        out = new bytes(2 + data.length * 2);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i = 0; i < data.length; i++) {
            out[2 + i * 2] = digits[uint8(data[i]) >> 4];
            out[3 + i * 2] = digits[uint8(data[i]) & 15];
        }
    }

    function _decimal(uint256 value) private pure returns (bytes memory out) {
        if (value == 0) return "0";
        uint256 digits;
        for (uint256 v = value; v > 0; v /= 10) digits++;
        out = new bytes(digits);
        for (; value > 0; value /= 10) out[--digits] = bytes1(uint8(48 + (value % 10)));
    }
}
