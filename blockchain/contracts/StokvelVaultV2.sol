// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title StokvelVaultV2
 * @notice Educational Avalanche Fuji prototype with group-specific payout rules.
 * @dev TESTNET ONLY. Unaudited. Do not use with real money.
 *      A group creator chooses the stokvel type and immutable payout rules.
 *      The frontend/backend must be updated for this new contract ABI.
 */
contract StokvelVaultV2 {
    enum StokvelType { Rotating, Savings, Emergency, Investment }

    struct Group {
        address admin;
        uint256 balance;
        uint256 threshold;
        uint256 contributionCount;
        uint256 payoutCount;
        uint256 nextRecipientIndex;
        uint64 nextPayoutAt;
        uint64 rotationInterval;
        uint16 maxPayoutBps; // 10000 = 100% of available group balance
        StokvelType groupType;
        bool rotationStarted;
        bool exists;
    }

    struct Payout {
        address proposer;
        address payable recipient;
        uint256 amount;
        string reason;
        uint256 approvals;
        bool executed;
    }

    mapping(bytes32 => Group) private groups;
    mapping(bytes32 => address[]) private members;
    mapping(bytes32 => mapping(address => bool)) public isMember;
    mapping(bytes32 => mapping(address => uint256)) public totalContributed;
    mapping(bytes32 => mapping(uint256 => Payout)) private payouts;
    mapping(bytes32 => mapping(uint256 => mapping(address => bool))) public hasApproved;
    bool private entered;

    event GroupCreated(
        bytes32 indexed groupKey,
        address indexed admin,
        StokvelType groupType,
        uint256 threshold,
        uint64 firstPayoutAt,
        uint64 rotationInterval,
        uint16 maxPayoutBps
    );
    event MemberAdded(bytes32 indexed groupKey, address indexed member);
    event RotationOrderSet(bytes32 indexed groupKey);
    event Contribution(bytes32 indexed groupKey, address indexed member, uint256 amount);
    event PayoutRequested(
        bytes32 indexed groupKey,
        uint256 indexed payoutId,
        address indexed proposer,
        address recipient,
        uint256 amount,
        string reason
    );
    event PayoutApproved(bytes32 indexed groupKey, uint256 indexed payoutId, address indexed approver, uint256 approvals);
    event PayoutExecuted(bytes32 indexed groupKey, uint256 indexed payoutId, address indexed recipient, uint256 amount);

    modifier valid(bytes32 key) {
        require(groups[key].exists, "No group");
        _;
    }
    modifier onlyMember(bytes32 key) {
        require(isMember[key][msg.sender], "Not a group member");
        _;
    }
    modifier adminOnly(bytes32 key) {
        require(groups[key].admin == msg.sender, "Admin only");
        _;
    }
    modifier nonReentrant() {
        require(!entered, "Reentry blocked");
        entered = true;
        _;
        entered = false;
    }

    /**
     * @param key Unique group identifier supplied by the application.
     * @param threshold Number of distinct member approvals required (2-20).
     * @param groupType 0=Rotating, 1=Savings, 2=Emergency, 3=Investment.
     * @param firstPayoutAt Earliest payout time (Unix seconds). Must be in the future
     *        for rotating/savings/investment groups; 0 for emergency groups.
     * @param rotationInterval Seconds between rotation payouts; rotating groups only.
     *        Example: 30 days = 2592000 seconds.
     * @param maxPayoutBps Maximum share of current group balance per payout
     *        (1-10000 basis points, e.g. 2500 = 25%).
     */
    function createGroup(
        bytes32 key,
        uint256 threshold,
        StokvelType groupType,
        uint64 firstPayoutAt,
        uint64 rotationInterval,
        uint16 maxPayoutBps
    ) external {
        require(key != bytes32(0), "Invalid group key");
        require(!groups[key].exists, "Group exists");
        require(threshold >= 2 && threshold <= 20, "Threshold 2-20");
        require(maxPayoutBps > 0 && maxPayoutBps <= 10000, "Invalid payout limit");

        if (groupType == StokvelType.Rotating) {
            require(firstPayoutAt > block.timestamp, "Future rotation start required");
            require(rotationInterval >= 1 days, "Rotation interval too short");
        } else if (groupType == StokvelType.Emergency) {
            require(firstPayoutAt == 0 && rotationInterval == 0, "Emergency has no lock");
        } else {
            require(firstPayoutAt > block.timestamp, "Future unlock required");
            require(rotationInterval == 0, "Interval only for rotating");
        }

        Group storage g = groups[key];
        g.admin = msg.sender;
        g.threshold = threshold;
        g.groupType = groupType;
        g.nextPayoutAt = firstPayoutAt;
        g.rotationInterval = rotationInterval;
        g.maxPayoutBps = maxPayoutBps;
        g.exists = true;

        members[key].push(msg.sender);
        isMember[key][msg.sender] = true;
        emit GroupCreated(key, msg.sender, groupType, threshold, firstPayoutAt, rotationInterval, maxPayoutBps);
        emit MemberAdded(key, msg.sender);
    }

    function addMember(bytes32 key, address wallet) external valid(key) adminOnly(key) {
        require(wallet != address(0), "Invalid wallet");
        require(!isMember[key][wallet], "Already a member");
        require(members[key].length < 20, "Maximum 20 members");
        // Once payouts rotate, the recipient order cannot be altered.
        require(!groups[key].rotationStarted, "Rotation already started");
        if (groups[key].groupType == StokvelType.Rotating) {
            require(groups[key].contributionCount == 0, "Rotation members locked after saving");
        }
        isMember[key][wallet] = true;
        members[key].push(wallet);
        emit MemberAdded(key, wallet);
    }

    /**
     * @notice The creator may set the order in which rotating members receive payouts.
     *         Do this after adding members but before the first contribution.
     */
    function setRotationOrder(bytes32 key, address[] calldata order)
        external valid(key) adminOnly(key)
    {
        Group storage g = groups[key];
        require(g.groupType == StokvelType.Rotating, "Not a rotating stokvel");
        require(g.contributionCount == 0 && !g.rotationStarted, "Rotation order locked");
        require(order.length == members[key].length, "Must include every member");
        for (uint256 i = 0; i < order.length; i++) {
            require(isMember[key][order[i]], "Unknown member in order");
            for (uint256 j = 0; j < i; j++) {
                require(order[j] != order[i], "Duplicate member in order");
            }
        }
        for (uint256 i = 0; i < order.length; i++) {
            members[key][i] = order[i];
        }
        emit RotationOrderSet(key);
    }

    function contribute(bytes32 key) external payable valid(key) onlyMember(key) {
        require(msg.value > 0, "Amount must be positive");
        Group storage g = groups[key];
        g.balance += msg.value;
        g.contributionCount += 1;
        totalContributed[key][msg.sender] += msg.value;
        emit Contribution(key, msg.sender, msg.value);
    }

    function requestPayout(
        bytes32 key,
        address payable recipient,
        uint256 amount,
        string calldata reason
    ) external valid(key) onlyMember(key) returns (uint256 id) {
        Group storage g = groups[key];
        require(isMember[key][recipient], "Recipient must be a member");
        require(amount > 0 && amount <= g.balance, "Insufficient balance");
        require(bytes(reason).length > 0 && bytes(reason).length <= 120, "Reason required, 120 max");
        _checkPayoutRules(key, recipient, amount);

        id = ++g.payoutCount;
        payouts[key][id] = Payout(msg.sender, recipient, amount, reason, 1, false);
        hasApproved[key][id][msg.sender] = true;
        emit PayoutRequested(key, id, msg.sender, recipient, amount, reason);
        emit PayoutApproved(key, id, msg.sender, 1);
    }

    function approvePayout(bytes32 key, uint256 id) external valid(key) onlyMember(key) {
        require(id > 0 && id <= groups[key].payoutCount, "Invalid request");
        Payout storage p = payouts[key][id];
        require(!p.executed, "Already released");
        require(!hasApproved[key][id][msg.sender], "Already approved");
        hasApproved[key][id][msg.sender] = true;
        p.approvals += 1;
        emit PayoutApproved(key, id, msg.sender, p.approvals);
    }

    function executePayout(bytes32 key, uint256 id) external valid(key) onlyMember(key) nonReentrant {
        Group storage g = groups[key];
        require(id > 0 && id <= g.payoutCount, "Invalid request");
        Payout storage p = payouts[key][id];
        require(!p.executed, "Already released");
        require(p.approvals >= g.threshold, "More approvals required");
        require(g.balance >= p.amount, "Insufficient balance");
        // Re-check all rules now: another payout may have changed the balance/order.
        _checkPayoutRules(key, p.recipient, p.amount);

        p.executed = true;
        g.balance -= p.amount;
        if (g.groupType == StokvelType.Rotating) {
            g.rotationStarted = true;
            g.nextRecipientIndex = (g.nextRecipientIndex + 1) % members[key].length;
            g.nextPayoutAt = uint64(block.timestamp + g.rotationInterval);
        }
        (bool ok,) = p.recipient.call{value: p.amount}("");
        require(ok, "Payout transfer failed");
        emit PayoutExecuted(key, id, p.recipient, p.amount);
    }

    function _checkPayoutRules(bytes32 key, address recipient, uint256 amount) internal view {
        Group storage g = groups[key];
        require(amount <= (g.balance * uint256(g.maxPayoutBps)) / 10000, "Payout exceeds limit");
        if (g.groupType == StokvelType.Rotating) {
            require(block.timestamp >= g.nextPayoutAt, "Rotation not due");
            require(recipient == members[key][g.nextRecipientIndex], "Not next rotation member");
        } else if (g.groupType == StokvelType.Savings || g.groupType == StokvelType.Investment) {
            require(block.timestamp >= g.nextPayoutAt, "Funds locked until payout date");
        }
        // Emergency groups have no time lock, but need approvals and obey payout cap.
    }

    function getGroup(bytes32 key) external view returns (
        address admin,
        uint256 balance,
        uint256 threshold,
        uint256 contributions,
        uint256 requests,
        bool exists
    ) {
        Group storage g = groups[key];
        return (g.admin, g.balance, g.threshold, g.contributionCount, g.payoutCount, g.exists);
    }

    function getGroupRules(bytes32 key) external view valid(key) returns (
        StokvelType groupType,
        uint64 nextPayoutAt,
        uint64 rotationInterval,
        uint16 maxPayoutBps,
        uint256 nextRecipientIndex,
        bool rotationStarted
    ) {
        Group storage g = groups[key];
        return (g.groupType, g.nextPayoutAt, g.rotationInterval, g.maxPayoutBps, g.nextRecipientIndex, g.rotationStarted);
    }

    function getMembers(bytes32 key) external view valid(key) returns (address[] memory) {
        return members[key];
    }

    function getPayout(bytes32 key, uint256 id) external view valid(key) returns (
        address proposer,
        address recipient,
        uint256 amount,
        string memory reason,
        uint256 approvals,
        bool executed
    ) {
        require(id > 0 && id <= groups[key].payoutCount, "Invalid request");
        Payout storage p = payouts[key][id];
        return (p.proposer, p.recipient, p.amount, p.reason, p.approvals, p.executed);
    }

    receive() external payable {
        revert("Use contribute");
    }
}
