const assert = require('node:assert/strict');
const { ethers } = require('hardhat');

describe('StokvelVault security and accounting', function () {
  it('tracks deposits, requires unique approvals, rejects premature and repeated payouts', async function () {
    const [alice, bob, outsider] = await ethers.getSigners();
    const vault = await (await ethers.getContractFactory('StokvelVault')).deploy();
    const key = ethers.id('synthetic-demo-only');
    await (await vault.connect(alice).createGroup(key,2)).wait();
    await (await vault.connect(alice).addMember(key,bob.address)).wait();
    await assert.rejects(async()=>{await vault.connect(outsider).contribute(key,{value:ethers.parseEther('0.5')});}, /Not a group member/);
    await (await vault.connect(alice).contribute(key,{value:ethers.parseEther('1')})).wait();
    assert.equal(await vault.totalContributed(key,alice.address),ethers.parseEther('1'));
    await (await vault.connect(alice).requestPayout(key,bob.address,ethers.parseEther('0.4'),'Group support')).wait();
    await assert.rejects(async()=>{await vault.connect(alice).executePayout(key,1);},/More approvals required/);
    await assert.rejects(async()=>{await vault.connect(alice).approvePayout(key,1);},/Already approved/);
    await (await vault.connect(bob).approvePayout(key,1)).wait();
    await (await vault.connect(alice).executePayout(key,1)).wait();
    assert.equal((await vault.getGroup(key)).balance, ethers.parseEther('0.6'));
    await assert.rejects(async()=>{await vault.connect(bob).executePayout(key,1);},/Already released/);
  });
});
