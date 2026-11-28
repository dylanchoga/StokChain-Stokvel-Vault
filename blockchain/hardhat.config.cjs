require('dotenv').config();
require('@nomicfoundation/hardhat-ethers');
const privateKey = process.env.FUJI_DEPLOYER_PRIVATE_KEY;
if (privateKey && !/^0x[a-fA-F0-9]{64}$/.test(privateKey)) {
  throw new Error('FUJI_DEPLOYER_PRIVATE_KEY must start 0x and contain 64 hex characters');
}
module.exports = {
  solidity: { version: '0.8.24', settings: { optimizer: { enabled: true, runs: 200 } } },
  networks: {
    fuji: {
      url: process.env.FUJI_RPC || 'https://api.avax-test.network/ext/bc/C/rpc',
      chainId: 43113,
      accounts: privateKey ? [privateKey] : []
    }
  }
};
