const assert = require('node:assert/strict');
const { ethers, network } = require('hardhat');

const eth = (s) => ethers.parseEther(s);
const key = (s) => ethers.id(`stokvel-v2-automated-${s}`);
const now = async () => Number((await ethers.provider.getBlock('latest')).timestamp);
const goto = async (when) => {
  await network.provider.send('evm_setNextBlockTimestamp', [when]);
  await network.provider.send('evm_mine');
};
const tx = async (pending) => (await pending).wait();

async function deploy() {
  const [alice, bob, carol, outsider] = await ethers.getSigners();
  const vault = await (await ethers.getContractFactory('StokvelVaultV2')).deploy();
  await vault.waitForDeployment();
  return { vault, alice, bob, carol, outsider };
}

describe('StokvelVaultV2 — automated rules, access and payment tests', function () {
  this.timeout(45000);

  it('creates all four stokvel types with the agreed immutable rules', async () => {
    const { vault, alice } = await deploy();
    const future = (await now()) + 3600;
    const types = [
      { name: 'rotate', t: 0, unlock: future, interval: 86400, cap: 10000 },
      { name: 'save', t: 1, unlock: future, interval: 0, cap: 3000 },
      { name: 'emergency', t: 2, unlock: 0, interval: 0, cap: 2500 },
      { name: 'invest', t: 3, unlock: future, interval: 0, cap: 6000 },
    ];
    for (const v of types) {
      const group = key(v.name);
      await tx(vault.createGroup(group, 2, v.t, v.unlock, v.interval, v.cap));
      const g = await vault.getGroup(group);
      const rules = await vault.getGroupRules(group);
      assert.equal(g.admin.toLowerCase(), alice.address.toLowerCase());
      assert.equal(g.threshold, 2n);
      assert.equal(g.exists, true);
      assert.equal(rules.groupType, BigInt(v.t));
      assert.equal(rules.nextPayoutAt, BigInt(v.unlock));
      assert.equal(rules.rotationInterval, BigInt(v.interval));
      assert.equal(rules.maxPayoutBps, BigInt(v.cap));
      await assert.rejects(vault.createGroup(group, 2, v.t, v.unlock, v.interval, v.cap), /Group exists/);
    }
  });

  it('rejects invalid thresholds, limits and date/interval rules', async () => {
    const { vault } = await deploy();
    const future = (await now()) + 3600;
    await assert.rejects(vault.createGroup(key('threshold'), 1, 2, 0, 0, 10000), /Threshold 2-20/);
    await assert.rejects(vault.createGroup(key('cap'), 2, 2, 0, 0, 0), /Invalid payout limit/);
    await assert.rejects(vault.createGroup(key('emergency-date'), 2, 2, future, 0, 10000), /Emergency has no lock/);
    await assert.rejects(vault.createGroup(key('early-savings'), 2, 1, 1, 0, 10000), /Future unlock required/);
    await assert.rejects(vault.createGroup(key('short-rotation'), 2, 0, future, 3600, 10000), /Rotation interval too short/);
  });

  it('contributes accurately and cannot be withdrawn without distinct approvals', async () => {
    const { vault, alice, bob, outsider } = await deploy();
    const k = key('emergency-payout');
    await tx(vault.createGroup(k, 2, 2, 0, 0, 10000));
    await assert.rejects(vault.connect(outsider).addMember(k, bob.address), /Admin only/);
    await tx(vault.addMember(k, bob.address));
    await assert.rejects(vault.connect(outsider).contribute(k, { value: eth('0.1') }), /Not a group member/);
    await tx(vault.contribute(k, { value: eth('1.0') }));
    await tx(vault.connect(bob).contribute(k, { value: eth('0.5') }));
    assert.equal(await vault.totalContributed(k, alice.address), eth('1.0'));
    assert.equal(await vault.totalContributed(k, bob.address), eth('0.5'));
    assert.equal((await vault.getGroup(k)).balance, eth('1.5'));
    await tx(vault.requestPayout(k, bob.address, eth('0.4'), 'Emergency support'));
    assert.equal((await vault.getPayout(k, 1)).approvals, 1n); // request = first vote
    await assert.rejects(vault.executePayout(k, 1), /More approvals required/);
    await assert.rejects(vault.approvePayout(k, 1), /Already approved/);
    await tx(vault.connect(bob).approvePayout(k, 1));
    const before = await ethers.provider.getBalance(bob.address);
    await tx(vault.executePayout(k, 1)); // sender alice, recipient bob
    const after = await ethers.provider.getBalance(bob.address);
    assert.equal(after - before, eth('0.4'), 'recipient gets exact AVAX amount');
    assert.equal((await vault.getGroup(k)).balance, eth('1.1'));
    assert.equal((await vault.getPayout(k, 1)).executed, true);
    await assert.rejects(vault.executePayout(k, 1), /Already released/);
  });

  it('locks savings until the agreed date and allows approved payout afterward', async () => {
    const { vault, bob } = await deploy();
    const k = key('savings-lock');
    const unlock = (await now()) + 4000;
    await tx(vault.createGroup(k, 2, 1, unlock, 0, 10000));
    await tx(vault.addMember(k, bob.address));
    await tx(vault.contribute(k, { value: eth('1') }));
    await assert.rejects(vault.requestPayout(k, bob.address, eth('0.1'), 'Year-end savings'), /Funds locked/);
    await goto(unlock + 1);
    await tx(vault.requestPayout(k, bob.address, eth('0.1'), 'Year-end savings'));
    await tx(vault.connect(bob).approvePayout(k, 1));
    await tx(vault.executePayout(k, 1));
    assert.equal((await vault.getGroup(k)).balance, eth('0.9'));
  });

  it('locks investment stokvel withdrawals until the specified date', async () => {
    const { vault, bob } = await deploy();
    const k = key('investment-lock');
    const unlock = (await now()) + 4000;
    await tx(vault.createGroup(k, 2, 3, unlock, 0, 10000));
    await tx(vault.addMember(k, bob.address));
    await tx(vault.contribute(k, { value: eth('1') }));
    await assert.rejects(vault.requestPayout(k, bob.address, eth('0.2'), 'Approved expense'), /Funds locked/);
    await goto(unlock + 1);
    await tx(vault.requestPayout(k, bob.address, eth('0.2'), 'Approved expense'));
    await tx(vault.connect(bob).approvePayout(k, 1));
    await tx(vault.executePayout(k, 1));
    assert.equal((await vault.getGroup(k)).balance, eth('0.8'));
  });

  it('enforces payout caps and rechecks cap after another payout changes the balance', async () => {
    const { vault, bob } = await deploy();
    const k = key('cap-check');
    await tx(vault.createGroup(k, 2, 2, 0, 0, 5000)); // 50% per request
    await tx(vault.addMember(k, bob.address));
    await tx(vault.contribute(k, { value: eth('1') }));
    await assert.rejects(vault.requestPayout(k, bob.address, eth('0.6'), 'Over cap'), /Payout exceeds limit/);
    await tx(vault.requestPayout(k, bob.address, eth('0.4'), 'First payout'));
    await tx(vault.requestPayout(k, bob.address, eth('0.4'), 'Second queued payout'));
    await tx(vault.connect(bob).approvePayout(k, 1));
    await tx(vault.connect(bob).approvePayout(k, 2));
    await tx(vault.executePayout(k, 1));
    await assert.rejects(vault.executePayout(k, 2), /Payout exceeds limit/);
  });

  it('rotates payouts in the chosen order and enforces the interval', async () => {
    const { vault, alice, bob, carol, outsider } = await deploy();
    const k = key('rotating');
    const first = (await now()) + 4000;
    await tx(vault.createGroup(k, 2, 0, first, 86400, 10000));
    await tx(vault.addMember(k, bob.address));
    await tx(vault.addMember(k, carol.address));
    await tx(vault.setRotationOrder(k, [bob.address, carol.address, alice.address]));
    assert.deepEqual((await vault.getMembers(k)).map(x => x.toLowerCase()),
      [bob.address, carol.address, alice.address].map(x => x.toLowerCase()));
    await tx(vault.contribute(k, { value: eth('1') }));
    await assert.rejects(vault.addMember(k, outsider.address), /Rotation members locked after saving/);
    await assert.rejects(vault.setRotationOrder(k, [alice.address, bob.address, carol.address]), /Rotation order locked/);
    await assert.rejects(vault.requestPayout(k, bob.address, eth('0.2'), 'First turn'), /Rotation not due/);
    await goto(first + 1);
    await assert.rejects(vault.requestPayout(k, alice.address, eth('0.2'), 'Wrong turn'), /Not next rotation member/);
    await tx(vault.requestPayout(k, bob.address, eth('0.2'), 'Bob turn'));
    await tx(vault.connect(bob).approvePayout(k, 1));
    await tx(vault.executePayout(k, 1));
    const r = await vault.getGroupRules(k);
    assert.equal(r.nextRecipientIndex, 1n);
    assert.equal(r.rotationStarted, true);
    await assert.rejects(vault.requestPayout(k, carol.address, eth('0.2'), 'Early Carol turn'), /Rotation not due/);
    await goto(Number(r.nextPayoutAt) + 1);
    await tx(vault.requestPayout(k, carol.address, eth('0.2'), 'Carol turn'));
    await tx(vault.connect(carol).approvePayout(k, 2));
    await tx(vault.executePayout(k, 2));
    assert.equal((await vault.getGroupRules(k)).nextRecipientIndex, 2n);
  });
});
