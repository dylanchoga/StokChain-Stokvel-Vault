// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title StokvelVault (Fuji educational prototype)
 * @notice Shared vault for many stokvel groups. The creator is initially the only member.
 *         Invitees become on-chain members only after the creator registers their wallet.
 * @dev TESTNET ONLY. Unaudited; do not use with real money.
 */
contract StokvelVault {
    struct Group {
        address admin;
        uint256 balance;
        uint256 threshold;
        uint256 contributionCount;
        uint256 payoutCount;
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

    event GroupCreated(bytes32 indexed groupKey, address indexed admin, uint256 threshold);
    event MemberAdded(bytes32 indexed groupKey, address indexed member);
    event Contribution(bytes32 indexed groupKey, address indexed member, uint256 amount);
    event PayoutRequested(bytes32 indexed groupKey, uint256 indexed payoutId, address indexed proposer, address recipient, uint256 amount, string reason);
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

    function createGroup(bytes32 key, uint256 threshold) external {
        require(key != bytes32(0), "Invalid group key");
        require(!groups[key].exists, "Group exists");
        require(threshold >= 2 && threshold <= 20, "Threshold 2-20");
        groups[key] = Group(msg.sender, 0, threshold, 0, 0, true);
        members[key].push(msg.sender);
        isMember[key][msg.sender] = true;
        emit GroupCreated(key, msg.sender, threshold);
        emit MemberAdded(key, msg.sender);
    }

    function addMember(bytes32 key, address wallet) external valid(key) adminOnly(key) {
        require(wallet != address(0), "Invalid wallet");
        require(!isMember[key][wallet], "Already a member");
        require(members[key].length < 20, "Maximum 20 members");
        isMember[key][wallet] = true;
        members[key].push(wallet);
        emit MemberAdded(key, wallet);
    }

    function contribute(bytes32 key) external payable valid(key) onlyMember(key) {
        require(msg.value > 0, "Amount must be positive");
        groups[key].balance += msg.value;
        groups[key].contributionCount += 1;
        totalContributed[key][msg.sender] += msg.value;
        emit Contribution(key, msg.sender, msg.value);
    }

    function requestPayout(bytes32 key, address payable recipient, uint256 amount, string calldata reason)
        external valid(key) onlyMember(key) returns (uint256 id)
    {
        require(isMember[key][recipient], "Recipient must be a group member");
        require(amount > 0 && amount <= groups[key].balance, "Insufficient balance");
        require(bytes(reason).length > 0 && bytes(reason).length <= 120, "Reason required, 120 max");
        id = ++groups[key].payoutCount;
        payouts[key][id] = Payout(msg.sender, recipient, amount, reason, 1, false);
        // A proposal counts as the proposer's approval; another member must agree.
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

    function executePayout(bytes32 key, uint256 id)
        external valid(key) onlyMember(key) nonReentrant
    {
        require(id > 0 && id <= groups[key].payoutCount, "Invalid request");
        Payout storage p = payouts[key][id];
        Group storage g = groups[key];
        require(!p.executed, "Already released");
        require(p.approvals >= g.threshold, "More approvals required");
        require(g.balance >= p.amount, "Insufficient balance");
        p.executed = true;
        g.balance -= p.amount;
        (bool ok,) = p.recipient.call{value: p.amount}("");
        require(ok, "Payout transfer failed");
        emit PayoutExecuted(key, id, p.recipient, p.amount);
    }

    function getGroup(bytes32 key) external view returns (
        address admin, uint256 balance, uint256 threshold,
        uint256 contributions, uint256 requests, bool exists
    ) {
        Group storage g=groups[key];
        return (g.admin, g.balance, g.threshold, g.contributionCount, g.payoutCount, g.exists);
    }
    function getMembers(bytes32 key) external view valid(key) returns(address[] memory) {
        return members[key];
    }
    function getPayout(bytes32 key, uint256 id) external view valid(key) returns(
        address proposer, address recipient, uint256 amount, string memory reason,
        uint256 approvals, bool executed
    ) {
        require(id > 0 && id <= groups[key].payoutCount, "Invalid request");
        Payout storage p=payouts[key][id];
        return (p.proposer,p.recipient,p.amount,p.reason,p.approvals,p.executed);
    }
    receive() external payable { revert("Use contribute"); }
}
