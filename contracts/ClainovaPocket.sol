// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IPocketToken {
    function transfer(address to, uint256 amount) external returns (bool);
}

interface IPocketVerify {
    function pqcVerify(bytes calldata key, bytes calldata signature, bytes calldata data) external view returns (bool);
}

interface IPocketKeys {
    function pqcKeyStatus(address account) external view returns (bool active, uint8 algorithm, bytes memory key, bool proven);
}

/// @title ClainovaPocket
/// @notice A recipient's fUSD pocket with a daily spending limit and phone recovery.
///         Not deployed: the live app pays recipients' own wallets.
/// @dev    - Every owner action is an intent signed with the owner account's ML-DSA-87
///           key, read from pqcKeyStatus (0x0a02) and checked with pqcVerify (0x0a01).
///           Anyone may submit it; the signature, not the sender, is the authority.
///           Each intent binds this chain, this pocket, a nonce and a deadline.
///         - Spending stays under a daily limit. The owner's key alone can lower it.
///           Raising it, or replacing the recovery key, also needs an attestation from the
///           recovery key after a fresh phone check, so a stolen device key alone can never
///           lift the limit: it can lose at most the limit each day.
///         - Lost device: the Clainova verifier, after checking the phone number again,
///           attests a new owner account. The move completes after 48 hours unless the
///           current owner's key vetoes it first, so a SIM swap alone can't take the pocket.
///         - ERC-1271: other contracts can check the owner's ML-DSA-87 signature.
contract ClainovaPocket {
    IPocketToken public immutable token;
    address public immutable factory;

    address public owner;
    /// @notice keccak256 of the ML-DSA-87 public key allowed to attest a recovery.
    bytes32 public recoveryKeyHash;
    uint128 public dailyLimit;
    uint128 public spentToday;
    uint64 public day;
    /// @notice The nonce the next owner intent must carry.
    uint64 public nonce;
    /// @notice The nonce the next recovery attestation must carry.
    uint64 public recoveryNonce;
    address public pendingOwner;
    uint64 public recoveryReadyAt;
    bool private locked;

    uint256 public constant DELAY = 48 hours;
    bytes32 public constant SEND = keccak256("ClainovaPocket/send/v1");
    bytes32 public constant LIMIT = keccak256("ClainovaPocket/limit/v1");
    bytes32 public constant RECOVERY_KEY = keccak256("ClainovaPocket/recovery-key/v1");
    bytes32 public constant CANCEL = keccak256("ClainovaPocket/cancel-recovery/v1");
    bytes32 public constant RECOVER = keccak256("ClainovaPocket/recover/v1");
    bytes32 public constant ERC1271 = keccak256("ClainovaPocket/erc1271/v1");
    uint256 private constant SIGNATURE = 4627;
    IPocketVerify private constant PQ = IPocketVerify(address(0x0a01));
    IPocketKeys private constant REGISTRY = IPocketKeys(address(0x0a02));

    event Initialized(address indexed owner, uint128 dailyLimit);
    event Sent(uint64 indexed nonce, address indexed to, uint128 amount);
    event LimitChanged(uint128 limit);
    event RecoveryKeyChanged(bytes32 keyHash);
    event RecoveryStarted(address indexed newOwner, uint64 readyAt);
    event RecoveryCancelled(address indexed newOwner);
    event Recovered(address indexed previousOwner, address indexed newOwner);

    modifier nonReentrant() {
        require(!locked, "Reentrant call");
        locked = true;
        _;
        locked = false;
    }

    constructor(IPocketToken asset) {
        token = asset;
        factory = msg.sender;
    }

    /// @notice Called once by the factory, in the transaction that creates the pocket.
    function initialize(address owner_, bytes32 keyHash, uint128 limit) external {
        require(msg.sender == factory && owner == address(0), "Already initialised");
        require(owner_ != address(0) && keyHash != bytes32(0) && limit > 0, "Invalid pocket");
        owner = owner_;
        recoveryKeyHash = keyHash;
        dailyLimit = limit;
        emit Initialized(owner_, limit);
    }

    // ---------------------------------------------------------------- spending

    /// @notice The exact bytes the owner signs to send `amount` to `to`.
    function sendMessage(address to, uint128 amount, uint64 intentNonce, uint64 deadline) public view returns (bytes memory) {
        return abi.encode(SEND, block.chainid, address(this), intentNonce, deadline, to, amount);
    }

    /// @notice Send fUSD with the owner's signature, within today's limit.
    function send(address to, uint128 amount, uint64 deadline, bytes calldata signature) external nonReentrant {
        uint64 used = nonce;
        _owner(signature, sendMessage(to, amount, used, deadline), deadline);
        uint64 today = uint64(block.timestamp / 1 days);
        if (today != day) {
            day = today;
            spentToday = 0;
        }
        require(to != address(0) && amount > 0 && uint256(spentToday) + amount <= dailyLimit, "Over the daily limit");
        spentToday += amount;
        (bool ok, bytes memory result) = address(token).call(abi.encodeCall(IPocketToken.transfer, (to, amount)));
        require(ok && (result.length == 0 || (result.length == 32 && abi.decode(result, (bool)))), "Transfer failed");
        emit Sent(used, to, amount);
    }

    function limitMessage(uint128 limit, uint64 intentNonce, uint64 deadline) public view returns (bytes memory) {
        return abi.encode(LIMIT, block.chainid, address(this), intentNonce, deadline, limit);
    }

    /// @notice Change the daily limit. Lowering it needs the owner's signature; raising it
    ///         also needs the recovery key's attestation of the same bytes (pass empty
    ///         `recoveryKey` and `attestation` when lowering).
    function setLimit(
        uint128 limit,
        uint64 deadline,
        bytes calldata signature,
        bytes calldata recoveryKey,
        bytes calldata attestation
    ) external nonReentrant {
        bytes memory signed = limitMessage(limit, nonce, deadline);
        _owner(signature, signed, deadline);
        require(limit > 0, "Invalid limit");
        if (limit > dailyLimit) require(_recoveryAttested(recoveryKey, attestation, signed), "Invalid recovery attestation");
        dailyLimit = limit;
        emit LimitChanged(limit);
    }

    // ---------------------------------------------------------------- recovery

    function recoveryKeyMessage(bytes32 keyHash, uint64 intentNonce, uint64 deadline) public view returns (bytes memory) {
        return abi.encode(RECOVERY_KEY, block.chainid, address(this), intentNonce, deadline, keyHash);
    }

    /// @notice Replace the key allowed to attest a recovery, for example after the
    ///         Clainova verifier rotates. Needs the owner's signature and the current
    ///         recovery key's attestation of the same bytes.
    function setRecoveryKey(
        bytes32 keyHash,
        uint64 deadline,
        bytes calldata signature,
        bytes calldata recoveryKey,
        bytes calldata attestation
    ) external nonReentrant {
        bytes memory signed = recoveryKeyMessage(keyHash, nonce, deadline);
        _owner(signature, signed, deadline);
        require(keyHash != bytes32(0), "Invalid key");
        bool attested = _recoveryAttested(recoveryKey, attestation, signed);
        require(attested, "Invalid recovery attestation");
        recoveryKeyHash = keyHash;
        emit RecoveryKeyChanged(keyHash);
    }

    /// @notice The exact bytes the recovery key signs to move this pocket to `newOwner`.
    function recoverMessage(address newOwner, uint64 attestationNonce, uint64 deadline) public view returns (bytes memory) {
        return abi.encode(RECOVER, block.chainid, address(this), attestationNonce, deadline, newOwner);
    }

    /// @notice Queue a move to `newOwner`, attested by the recovery key after a new phone check.
    function startRecovery(address newOwner, uint64 deadline, bytes calldata recoveryKey, bytes calldata attestation)
        external
        nonReentrant
    {
        require(block.timestamp <= deadline, "Signature expired");
        require(newOwner != address(0) && newOwner != owner, "Invalid owner");
        require(
            _recoveryAttested(recoveryKey, attestation, recoverMessage(newOwner, recoveryNonce, deadline)),
            "Invalid recovery attestation"
        );
        recoveryNonce++;
        pendingOwner = newOwner;
        recoveryReadyAt = uint64(block.timestamp + DELAY);
        emit RecoveryStarted(newOwner, recoveryReadyAt);
    }

    function cancelMessage(address newOwner, uint64 intentNonce, uint64 deadline) public view returns (bytes memory) {
        return abi.encode(CANCEL, block.chainid, address(this), intentNonce, deadline, newOwner);
    }

    /// @notice The current owner's veto of a queued recovery.
    function cancelRecovery(uint64 deadline, bytes calldata signature) external nonReentrant {
        address queued = pendingOwner;
        require(queued != address(0), "No recovery queued");
        _owner(signature, cancelMessage(queued, nonce, deadline), deadline);
        pendingOwner = address(0);
        recoveryReadyAt = 0;
        emit RecoveryCancelled(queued);
    }

    /// @notice After 48 hours without a veto, anyone may complete the move. The new
    ///         owner must already hold a possession-proven ML-DSA-87 key.
    function finishRecovery() external nonReentrant {
        address next = pendingOwner;
        require(next != address(0) && block.timestamp >= recoveryReadyAt, "Recovery not ready");
        _key(next);
        emit Recovered(owner, next);
        owner = next;
        pendingOwner = address(0);
        recoveryReadyAt = 0;
    }

    // ---------------------------------------------------------------- signatures

    /// @notice ERC-1271: valid when the owner's ML-DSA-87 key signed
    ///         abi.encode(ERC1271, chain id, this pocket, hash).
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        bytes memory key = _ownerKeyOrEmpty();
        bool valid = key.length > 0 && signature.length == SIGNATURE &&
            PQ.pqcVerify(key, signature, abi.encode(ERC1271, block.chainid, address(this), hash));
        return valid ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    /// @dev The owner's key, or empty when it isn't active and possession-proven.
    function _ownerKeyOrEmpty() private view returns (bytes memory) {
        (bool active, uint8 algorithm, bytes memory key, bool proven) = REGISTRY.pqcKeyStatus(owner);
        return active && algorithm == 1 && proven ? key : bytes("");
    }

    function _key(address account) private view returns (bytes memory key) {
        bool active;
        uint8 algorithm;
        bool proven;
        (active, algorithm, key, proven) = REGISTRY.pqcKeyStatus(account);
        require(active && algorithm == 1 && proven, "Register a possession-proven ML-DSA key");
    }

    /// @dev The recovery key, given in full and matching the stored hash, signed `signed`.
    function _recoveryAttested(bytes calldata recoveryKey, bytes calldata attestation, bytes memory signed)
        private
        view
        returns (bool)
    {
        return keccak256(recoveryKey) == recoveryKeyHash && attestation.length == SIGNATURE &&
            PQ.pqcVerify(recoveryKey, attestation, signed);
    }

    function _owner(bytes calldata signature, bytes memory signed, uint64 deadline) private {
        require(block.timestamp <= deadline, "Signature expired");
        bytes memory key = _key(owner);
        require(signature.length == SIGNATURE && PQ.pqcVerify(key, signature, signed), "Invalid owner signature");
        nonce++;
    }
}

/// @title ClainovaPocketFactory
/// @notice One pocket per owner account, at an address anyone can work out in advance.
contract ClainovaPocketFactory {
    address public immutable implementation;

    event PocketCreated(address indexed owner, address pocket);

    constructor(IPocketToken asset) {
        require(address(asset).code.length > 0, "Invalid token");
        implementation = address(new ClainovaPocket(asset));
    }

    /// @dev EIP-1167 minimal proxy pointing at the implementation.
    function _code() private view returns (bytes memory) {
        return abi.encodePacked(hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", implementation, hex"5af43d82803e903d91602b57fd5bf3");
    }

    /// @notice The pocket address for `owner`, whether or not it exists yet.
    function pocketFor(address owner) public view returns (address) {
        bytes32 hash = keccak256(abi.encodePacked(bytes1(0xff), address(this), keccak256(abi.encode(owner)), keccak256(_code())));
        return address(uint160(uint256(hash)));
    }

    /// @notice Create the caller's pocket. Only the owner can create its own, so nobody
    ///         can claim someone else's address with a recovery key or limit of their choosing.
    function create(bytes32 recoveryKeyHash, uint128 limit) external returns (address pocket) {
        bytes memory code = _code();
        bytes32 salt = keccak256(abi.encode(msg.sender));
        assembly {
            pocket := create2(0, add(code, 0x20), mload(code), salt)
        }
        require(pocket != address(0), "Pocket exists");
        ClainovaPocket(pocket).initialize(msg.sender, recoveryKeyHash, limit);
        emit PocketCreated(msg.sender, pocket);
    }
}
