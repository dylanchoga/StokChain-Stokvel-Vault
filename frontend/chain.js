
// Wallets sign their OWN transactions. Never ask for or store a private key here.
export const FUJI = 43113;
export const RPC = 'https://avalanche-fuji-c-chain-rpc.publicnode.com';
export const EXPLORER = 'https://testnet.snowtrace.io';

export const ABI = [
  'event GroupCreated(bytes32 indexed groupKey,address indexed admin,uint256 threshold)',
  'event MemberAdded(bytes32 indexed groupKey,address indexed member)',
  'event Contribution(bytes32 indexed groupKey,address indexed member,uint256 amount)',
  'event PayoutRequested(bytes32 indexed groupKey,uint256 indexed payoutId,address indexed proposer,address recipient,uint256 amount,string reason)',
  'event PayoutApproved(bytes32 indexed groupKey,uint256 indexed payoutId,address indexed approver,uint256 approvals)',
  'event PayoutExecuted(bytes32 indexed groupKey,uint256 indexed payoutId,address indexed recipient,uint256 amount)',
  'function createGroup(bytes32,uint256)',
  'function addMember(bytes32,address)',
  'function contribute(bytes32) payable',
  'function requestPayout(bytes32,address,uint256,string)',
  'function approvePayout(bytes32,uint256)',
  'function executePayout(bytes32,uint256)',
  'function getGroup(bytes32) view returns(address admin,uint256 balance,uint256 threshold,uint256 contributions,uint256 requests,bool exists)',
  'function getMembers(bytes32) view returns(address[])',
  'function getPayout(bytes32,uint256) view returns(address proposer,address recipient,uint256 amount,string reason,uint256 approvals,bool executed)',
  'function totalContributed(bytes32,address) view returns(uint256)',
  'function hasApproved(bytes32,uint256,address) view returns(bool)',
  'function isMember(bytes32,address) view returns(bool)'
];

// V1 remains available for existing groups; new V2 groups use a different ABI.
export const ABI_V2 = [
  ...ABI.filter(item => !item.startsWith('event GroupCreated(') && !item.startsWith('function createGroup(')),
  'event GroupCreated(bytes32 indexed groupKey,address indexed admin,uint8 groupType,uint256 threshold,uint64 firstPayoutAt,uint64 rotationInterval,uint16 maxPayoutBps)',
  'event RotationOrderSet(bytes32 indexed groupKey)',
  'function createGroup(bytes32,uint256,uint8,uint64,uint64,uint16)',
  'function setRotationOrder(bytes32,address[])',
  'function getGroupRules(bytes32) view returns(uint8 groupType,uint64 nextPayoutAt,uint64 rotationInterval,uint16 maxPayoutBps,uint256 nextRecipientIndex,bool rotationStarted)'
];

export function contractFor(config, group){
  if(Number(group?.contract_version)===2) return config?.v2_contract_address||'';
  return config?.contract_address||'';
}

let ethersLib;

export async function ethersJS(){
 if(!ethersLib){
   try {
     ethersLib = await import('https://cdn.jsdelivr.net/npm/ethers@6.13.5/+esm');
   }
   catch {
     ethersLib = await import('https://esm.sh/ethers@6.13.5');
   }
 }
 return ethersLib;
}

export function short(address){
  return address ? `${address.slice(0,6)}…${address.slice(-4)}`:'—';
}

export async function ensureFuji(){
 if(!window.avalanche)
   throw new Error('Install a browser wallet (Core or MetaMask) to use Fuji.');

 let id = await window.avalanche.request({method:'eth_chainId'});

 if(parseInt(id,16)!==FUJI){
   try {
     await window.avalanche.request({
       method:'wallet_switchEthereumChain',
       params:[{chainId:'0xa869'}]
     });
   }
   catch(err){
     if(err.code!==4902) throw err;

     await window.avalanche.request({
       method:'wallet_addEthereumChain',
       params:[{
         chainId:'0xa869',
         chainName:'Avalanche Fuji C-Chain',
         nativeCurrency:{
           name:'AVAX',
           symbol:'AVAX',
           decimals:18
         },
         rpcUrls:[RPC],
         blockExplorerUrls:[EXPLORER]
       }]
     });
   }
 }
}

export async function wallet(){
 await ensureFuji();

 const ethers=await ethersJS();
 const provider=new ethers.BrowserProvider(window.avalanche);

 await provider.send('eth_requestAccounts',[]);

 const signer=await provider.getSigner();

 return {
   ethers,
   provider,
   signer,
   address:(await signer.getAddress()).toLowerCase()
 };
}

export async function readContract(address,version=1){
 if(!address)
   throw new Error('Contract not configured. Deploy V2 on Fuji before publishing a V2 group.');

 const ethers=await ethersJS();

 const provider=new ethers.JsonRpcProvider(
   RPC,
   FUJI,
   {staticNetwork:true}
 );

 if((await provider.getCode(address))==='0x')
   throw new Error('Configured Fuji contract not deployed.');

 return new ethers.Contract(
   address,
   Number(version)===2?ABI_V2:ABI,
   provider
 );
}

export async function signedContract(address,requiredWallet,version=1){
 if(!address)
   throw new Error('Smart contract not deployed. Follow the Fuji deployment instructions first.');

 const w=await wallet();

 if(requiredWallet && w.address!==requiredWallet.toLowerCase())
   throw new Error('Connected wallet differs from the one linked to this account. Switch wallet and try again.');

 return {
   contract:new w.ethers.Contract(
     address,
     Number(version)===2?ABI_V2:ABI,
     w.signer
   ),
   ...w
 };
}

export async function walletTx(promise){
 const tx=await promise;

 if(!tx.hash)
   throw new Error('Wallet did not return a transaction.');

 const receipt=await tx.wait(1);

 if(!receipt || Number(receipt.status)!==1)
   throw new Error('Transaction failed or reverted.');

 return {
   hash:tx.hash,
   block:receipt.blockNumber
 };
}

export function avax(wei,precision=4){
 const val=Number(wei)/1e18;

 return Number.isFinite(val)
   ? val.toLocaleString('en-ZA',{maximumFractionDigits:precision})
   : '—';
}

export function txUrl(hash){
 return `${EXPLORER}/tx/${hash}`;
}

export function addressUrl(address){
 return `${EXPLORER}/address/${address}`;
}

export async function chainSnapshot(config, group, names){
 if(group.status!=='active') return null;

 const address=contractFor(config,group);
 const version=Number(group.contract_version||1);

 if(!address)
   throw new Error(
     version===2
       ? 'Deploy V2 on Fuji before publishing this group'
       : 'No deployed contract configured'
   );

 const c=await readContract(address,version);
 const key=group.chain_key;

 const details=await c.getGroup(key);

 if(!details[5])
   throw new Error('On-chain group not found');

 const wallets=await c.getMembers(key);

 const members=await Promise.all(
   wallets.map(async address=>({
     wallet:address.toLowerCase(),
     name:names[address.toLowerCase()]||short(address),
     contributed:await c.totalContributed(key,address)
   }))
 );

 const requestCount=Number(details[4]);
 const start=Math.max(1,requestCount-49);
 const requests=[];

 for(let id=start;id<=requestCount;id++){
   const p=await c.getPayout(key,id);

   requests.push({
     id,
     proposer:p[0].toLowerCase(),
     recipient:p[1].toLowerCase(),
     amount:p[2],
     reason:p[3],
     approvals:Number(p[4]),
     executed:p[5]
   });
 }

 // Incrementally index confirmed Fuji logs rather than requesting the entire
 // history at each page load. Public RPCs rate-limit large bursts of eth_getLogs.
 const eventSpecs=[
   'Contribution',
   'PayoutRequested',
   'PayoutApproved',
   'PayoutExecuted'
 ];

 let activity=[],historyError='';

 try {
   const provider=c.runner;
   const lastBlock=await provider.getBlockNumber();
   const firstBlock=Number(group.chain_block);

   if(!Number.isSafeInteger(firstBlock) || firstBlock<0)
     throw new Error('Invalid group creation block');

   const storageKey=`stokvel-fuji-v3:${address.toLowerCase()}:${key.toLowerCase()}`;

   let history={
     nextBlock:firstBlock,
     events:[]
   };

   try {
     const saved=JSON.parse(localStorage.getItem(storageKey)||'null');

     if(
       saved &&
       Number.isSafeInteger(saved.nextBlock) &&
       saved.nextBlock>=firstBlock &&
       Array.isArray(saved.events)
     ){
       history={
         nextBlock:saved.nextBlock,
         events:saved.events
       };
     }
   }
   catch (_) {
     // Storage may be unavailable, but blockchain data still works.
   }

   const topicHashes=eventSpecs.map(
     name=>c.interface.getEvent(name).topicHash
   );

   const seen=new Set(
     history.events.map(x=>`${x.tx}:${x.logIndex}`)
   );

   async function retrieve(fromBlock,toBlock){
     if(fromBlock>toBlock) return;

     const logs=await provider.getLogs({
       address,
       fromBlock,
       toBlock,
       topics:[topicHashes,key]
     });

     for(const log of logs){
       const parsed=c.interface.parseLog(log);

       if(!parsed) continue;

       const type=parsed.name;

       const rec={
         type,
         tx:log.transactionHash,
         logIndex:log.index,
         block:log.blockNumber,
         actor:(
           type==='Contribution'
             ? parsed.args.member
             : type==='PayoutRequested'
               ? parsed.args.proposer
               : type==='PayoutApproved'
                 ? parsed.args.approver
                 : parsed.args.recipient
         ).toLowerCase(),
         amount:type==='PayoutApproved'
           ? null
           : parsed.args.amount.toString(),
         requestId:type==='Contribution'
           ? null
           : Number(parsed.args.payoutId)
       };

       const identity=`${rec.tx}:${rec.logIndex}`;

       if(!seen.has(identity)){
         history.events.push(rec);
         seen.add(identity);
       }
     }
   }

   // One latest-block window makes new contributions visible immediately.
   // Two 100-block historical windows per refresh progressively fill older history.
   const recentFrom=Math.max(firstBlock,lastBlock-99);

   let failed=false;

   try {
     await retrieve(recentFrom,lastBlock);
   }
   catch(err){
     failed=true;
     console.warn('Fuji latest activity temporarily unavailable',err);
   }

   if(!failed){
     for(let i=0;i<2 && history.nextBlock<=lastBlock;i++){
       const from=history.nextBlock;
       const to=Math.min(from+99,lastBlock);

       try {
         await retrieve(from,to);
         history.nextBlock=to+1;
       }
       catch(err){
         failed=true;
         console.warn('Fuji historical activity paused (RPC limit)',err);
         break;
       }
     }
   }

   history.events.sort(
     (a,b)=>a.block-b.block || a.logIndex-b.logIndex
   );

   if(history.events.length>500)
     history.events=history.events.slice(-500);

   try {
     localStorage.setItem(
       storageKey,
       JSON.stringify(history)
     );
   }
   catch (_) {}

   activity=[...history.events].reverse();

   if(failed){
     historyError='Blockchain activity is temporarily rate-limited. The displayed transactions are previously verified records; retry later.';
   }
   else if(
     history.nextBlock<=recentFrom &&
     Number(details[3])>activity.filter(
       x=>x.type==='Contribution'
     ).length
   ){
     historyError='Older activity is still being indexed gradually. Confirmed group balance and contribution count are up to date.';
   }
 }
 catch(err){
   console.warn('Fuji activity load failed',err);

   historyError='Transaction history is temporarily unavailable. The balance is read directly from Fuji.';
 }

 const rules=version===2
   ? await c.getGroupRules(key)
   : null;

 return {
   balance:details[1],
   threshold:Number(details[2]),
   contributionCount:Number(details[3]),
   requestCount,
   wallets:wallets.map(x=>x.toLowerCase()),
   members,
   requests,
   activity,
   historyError,
   rules:rules
     ? {
         groupType:Number(rules[0]),
         nextPayoutAt:Number(rules[1]),
         rotationInterval:Number(rules[2]),
         maxPayoutBps:Number(rules[3]),
         nextRecipientIndex:Number(rules[4]),
         rotationStarted:Boolean(rules[5])
       }
     : null
 };
}
