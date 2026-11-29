// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IFestUSD {
    function transfer(address recipient, uint256 amount) external returns (bool);
    function transferFrom(address owner, address recipient, uint256 amount) external returns (bool);
}
interface IVerify {
    function pqcVerify(bytes calldata key, bytes calldata signature, bytes calldata message) external view returns (bool);
}
interface IKeyStatus {
    function pqcKeyStatus(address account) external view returns (bool, uint8, bytes memory, bool);
}

/// @title ClainovaClaimsV4
/// @notice Pay someone by phone number before they have a wallet. A payment waits here
///         until its recipient collects it. In V4 a claim needs three independent things:
///         1. the link secret: `fund` stores only keccak256(secret), and the secret travels
///            in the invitation link's #fragment, which browsers never send to a server;
///         2. the recipient's own ML-DSA-87 signature over the claim, checked with pqcVerify
///            (0x0a01) against the key pqcKeyStatus (0x0a02) reports for the caller, which
///            must be registered and possession-proven;
///         3. attestations from k of the n verifier keys (ML-DSA-87, pqcVerify) that the
///            caller proved the phone number.
///         A leaked verifier key alone, a link alone, or a wallet alone moves nothing.
/// @dev Security notes:
///      - The guardian (an offline ML-DSA-87 key) can replace the verifier set or freeze
///        claims, and can never move funds. A refund after expiry always pays the sender.
///      - Guardian messages bind a domain, the chain, this contract and a nonce that must
///        equal `guardianNonce` and then increments, so each signature works once, here.
///      - Verifier keys must be distinct and differ from the guardian key, so one key can
///        never count twice towards the threshold.
///      - Attestations and recipient signatures bind the chain, this contract, the payment,
///        the destination and a deadline, so neither can be replayed elsewhere.
///      - A refund triggered by someone other than the sender pays them a small capped tip
///        from the payment, so expired payments get returned without the sender acting.
contract ClainovaClaimsV4 {
    enum State { Missing, Funded, Collected, Refunded }
    struct Payment {
        address sender;
        uint64 expiry;
        State state;
        uint128 amount;
        address recipient;
        bytes32 secretCommit;
    }
    struct Deposit {
        bytes32 salt;
        uint128 amount;
        uint64 expiry;
        bytes32 secretCommit;
    }

    mapping(bytes32 => Payment) public payments;
    IFestUSD public immutable token;
    /// @notice ML-DSA-87 public keys of the verifiers. Replaceable only by the guardian.
    bytes[] private verifierKeys;
    /// @notice How many verifier attestations a claim needs.
    uint8 public threshold;
    /// @notice ML-DSA-87 public key of the offline guardian. Written once in the constructor.
    bytes public guardianKey;
    /// @notice The nonce the next guardian message must carry.
    uint64 public guardianNonce;
    /// @notice True after a guardian freeze, until the next rotation.
    bool public frozen;

    bytes32 public constant DOMAIN = keccak256("Clainova/collect/v4");
    /// @notice The native chain id QoreSign puts in front of signed messages.
    string public constant NATIVE_CHAIN = "qorechain-diana";
    bytes32 public constant ROTATE = keccak256("Clainova/rotate-verifiers/v4");
    bytes32 public constant FREEZE = keccak256("Clainova/freeze-claims/v4");
    uint256 public constant MAX_PERIOD = 30 days;
    uint256 public constant MAX_VERIFIERS = 3;
    uint256 public constant MAX_BATCH = 50;
    /// @notice A third party who returns an expired payment gets 0.5% of it, at most 0.1 fUSD.
    uint256 public constant REFUND_TIP_BPS = 50;
    uint256 public constant REFUND_TIP_CAP = 100000;
    uint256 private constant KEY = 2592;
    uint256 private constant SIGNATURE = 4627;
    IVerify private constant PQ = IVerify(address(0x0a01));
    IKeyStatus private constant REGISTRY = IKeyStatus(address(0x0a02));
    uint256 private unlocked = 1;

    event Funded(bytes32 indexed id, address indexed sender, uint128 amount, uint64 expiry);
    event Collected(bytes32 indexed id, address indexed recipient);
    event Refunded(bytes32 indexed id, address indexed sender, address indexed caller, uint256 tip);
    event VerifiersRotated(uint64 indexed nonce, uint8 threshold, bytes32 keysHash);
    event ClaimsFrozen(uint64 indexed nonce);

    modifier nonReentrant() {
        require(unlocked == 1, "Reentrant call");
        unlocked = 2;
        _;
        unlocked = 1;
    }

    constructor(IFestUSD asset, bytes[] memory keys, uint8 k, bytes memory guardian) {
        require(address(asset).code.length > 0 && _validKey(guardian), "Invalid configuration");
        guardianKey = guardian;
        _setVerifiers(keys, k);
        token = asset;
    }

    // ---------------------------------------------------------------- funding

    /// @notice Deposit `amount` for a new invitation that can be collected until `expiry`.
    ///         `secretCommit` is keccak256 of the link secret; it can't be zero.
    function fund(bytes32 salt, uint128 amount, uint64 expiry, bytes32 secretCommit)
        external
        nonReentrant
        returns (bytes32 id)
    {
        id = _open(Deposit(salt, amount, expiry, secretCommit));
        _call(abi.encodeCall(IFestUSD.transferFrom, (msg.sender, address(this), amount)), "Deposit failed");
    }

    /// @notice Fund up to 50 invitations with one token transfer.
    function fundMany(Deposit[] calldata deposits) external nonReentrant returns (bytes32[] memory ids) {
        require(deposits.length > 0 && deposits.length <= MAX_BATCH, "Invalid batch");
        ids = new bytes32[](deposits.length);
        uint256 total;
        for (uint256 i = 0; i < deposits.length; i++) {
            ids[i] = _open(deposits[i]);
            total += deposits[i].amount;
        }
        _call(abi.encodeCall(IFestUSD.transferFrom, (msg.sender, address(this), total)), "Deposit failed");
    }

    function _open(Deposit memory d) private returns (bytes32 id) {
        require(
            d.amount > 0 && d.expiry > block.timestamp && d.expiry <= block.timestamp + MAX_PERIOD &&
                d.secretCommit != bytes32(0),
            "Invalid payment"
        );
        id = keccak256(abi.encode(msg.sender, d.salt));
        require(payments[id].state == State.Missing, "Duplicate payment");
        payments[id] = Payment(msg.sender, d.expiry, State.Funded, d.amount, address(0), d.secretCommit);
        emit Funded(id, msg.sender, d.amount, d.expiry);
    }

    // ---------------------------------------------------------------- claiming

    /// @notice The exact bytes each verifier signs for `destination`.
    function message(bytes32 id, address destination, uint64 deadline) public view returns (bytes memory) {
        return abi.encode(DOMAIN, block.chainid, address(this), id, destination, deadline);
    }

    /// @notice The exact bytes the recipient's own ML-DSA-87 key signs to collect `id`.
    ///         It is QoreSign's message-signing format, "qorechain-msg-v1|<chain id>|" and
    ///         a sentence, so QoreX can show the user what they approve (signArbitrary) and
    ///         a Clainova wallet signs the same bytes. Only this contract, chain, payment,
    ///         wallet and deadline match it.
    function recipientMessage(bytes32 id, address destination, uint64 deadline) public view returns (bytes memory) {
        return abi.encodePacked(
            "qorechain-msg-v1|",
            NATIVE_CHAIN,
            "|Clainova: collect payment ",
            _hex(abi.encodePacked(id)),
            " into ",
            _hex(abi.encodePacked(destination)),
            " before ",
            _decimal(deadline),
            " (contract ",
            _hex(abi.encodePacked(address(this))),
            ", chain ",
            _decimal(block.chainid),
            ")"
        );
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

    /// @notice Collect a funded payment.
    /// @param secret The link secret; its keccak256 must match the payment's commitment.
    /// @param attestations One entry per verifier key, in order; empty where a verifier
    ///        did not sign. At least `threshold` must verify.
    /// @param recipientSignature The caller's own ML-DSA-87 signature over `recipientMessage`.
    function claim(
        bytes32 id,
        uint64 deadline,
        bytes32 secret,
        bytes[] calldata attestations,
        bytes calldata recipientSignature
    ) external nonReentrant {
        require(!frozen, "Claims frozen");
        Payment storage payment = payments[id];
        require(payment.state == State.Funded, "Payment closed");
        require(block.timestamp < deadline && deadline <= payment.expiry, "Signature expired");
        require(keccak256(abi.encodePacked(secret)) == payment.secretCommit, "Wrong link secret");
        _recipientSigned(id, deadline, recipientSignature);
        require(_attested(attestations, message(id, msg.sender, deadline)), "Invalid attestation");
        payment.state = State.Collected;
        payment.recipient = msg.sender;
        _call(abi.encodeCall(IFestUSD.transfer, (msg.sender, payment.amount)), "Payout failed");
        emit Collected(id, msg.sender);
    }

    /// @dev The caller's registered, possession-proven ML-DSA-87 key must have signed the claim.
    function _recipientSigned(bytes32 id, uint64 deadline, bytes calldata signature) private view {
        (bool active, uint8 algorithm, bytes memory key, bool proven) = REGISTRY.pqcKeyStatus(msg.sender);
        require(active && algorithm == 1 && proven, "Register a possession-proven ML-DSA key");
        require(
            signature.length == SIGNATURE && PQ.pqcVerify(key, signature, recipientMessage(id, msg.sender, deadline)),
            "Invalid recipient signature"
        );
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
    ///         caller other than the sender keeps a small capped tip for doing it.
    function refund(bytes32 id) external nonReentrant {
        Payment storage payment = payments[id];
        require(payment.state == State.Funded && block.timestamp >= payment.expiry, "Refund unavailable");
        payment.state = State.Refunded;
        uint256 tip;
        if (msg.sender != payment.sender) {
            tip = (uint256(payment.amount) * REFUND_TIP_BPS) / 10000;
            if (tip > REFUND_TIP_CAP) tip = REFUND_TIP_CAP;
        }
        if (tip > 0) _call(abi.encodeCall(IFestUSD.transfer, (msg.sender, tip)), "Tip failed");
        _call(abi.encodeCall(IFestUSD.transfer, (payment.sender, payment.amount - tip)), "Refund failed");
        emit Refunded(id, payment.sender, msg.sender, tip);
    }

    // ---------------------------------------------------------------- guardian

    function verifierCount() external view returns (uint256) {
        return verifierKeys.length;
    }

    function verifierKey(uint256 index) external view returns (bytes memory) {
        return verifierKeys[index];
    }

    /// @notice The exact bytes the guardian signs to install `keys` with threshold `k`.
    function rotateMessage(bytes[] calldata keys, uint8 k, uint64 nonce) public view returns (bytes memory) {
        return abi.encode(ROTATE, block.chainid, address(this), nonce, k, keccak256(abi.encode(keys)));
    }

    /// @notice The exact bytes the guardian signs to freeze claims.
    function freezeMessage(uint64 nonce) public view returns (bytes memory) {
        return abi.encode(FREEZE, block.chainid, address(this), nonce);
    }

    /// @notice Replace the verifier set with a guardian signature. Also lifts a freeze.
    function rotateVerifiers(bytes[] calldata keys, uint8 k, uint64 nonce, bytes calldata signature)
        external
        nonReentrant
    {
        _guardian(signature, rotateMessage(keys, k, nonce), nonce);
        _setVerifiers(keys, k);
        frozen = false;
        emit VerifiersRotated(nonce, k, keccak256(abi.encode(keys)));
    }

    /// @notice Stop all claims with a guardian signature, until the next rotation.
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

    /// @dev Token call that checks success and the return value. Empty return data is
    ///      accepted for tokens that do not return a bool.
    function _call(bytes memory data, string memory reason) private {
        (bool ok, bytes memory result) = address(token).call(data);
        require(ok && (result.length == 0 || (result.length == 32 && abi.decode(result, (bool)))), reason);
    }
}
