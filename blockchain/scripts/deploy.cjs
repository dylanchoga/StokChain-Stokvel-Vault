const hre = require('hardhat');
const fs = require('fs');
const path = require('path');
async function main() {
  if (hre.network.name !== 'fuji') throw new Error('This script deploys only on Fuji');
  const network = await hre.ethers.provider.getNetwork();
  if (network.chainId !== 43113n) throw new Error('Wrong chain ID: expected 43113');
  const [deployer] = await hre.ethers.getSigners();
  if (!deployer) throw new Error('Configure dedicated TESTNET private key in blockchain/.env');
  console.log('Deploying from:', deployer.address);
  const Vault = await hre.ethers.getContractFactory('StokvelVault');
  const vault = await Vault.deploy();
  await vault.waitForDeployment();
  const address = await vault.getAddress();
  const tx = vault.deploymentTransaction();
  const receipt = await tx.wait();
  const payload = { address, chainId: 43113, deployer: deployer.address, txHash: tx.hash, blockNumber: receipt.blockNumber };
  fs.writeFileSync(path.join(__dirname, '..', 'deployment-fuji.json'), JSON.stringify(payload, null, 2));
  console.log('StokvelVault on Fuji:', address);
  console.log('Saved deployment-fuji.json. Restart Python to reload if necessary.');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
