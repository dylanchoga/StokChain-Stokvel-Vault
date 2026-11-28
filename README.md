# Stokvel Vault · Team1 × OKX mini-hackathon

A clean, **invite-only, multi-user** Stokvel Vault application for **Avalanche Fuji (chain 43113)**. Built from scratch for the four-track event's Stokvel Vault challenge. **This is an educational, unaudited TESTNET prototype. No actual funds, real deposits, or personal financial records.**

## What the app does (real behavior, no fake data)

1. A person **registers with email/password**, then links a browser wallet by signing a one-time verification message. The backend verifies that signature against their wallet address. Passwords are stored as **Argon2 password hashes**; the browser gets an HttpOnly session cookie, not a fake localStorage login.
2. Any signed-in, wallet-linked person can **create a stokvel group**. The group is a **draft** in SQLite until its creator publishes the group on Fuji by signing a transaction. Approval threshold is chosen by the creator (**2–20 approvals**, fixed after publication).
3. The creator generates a **secret invitation code**. Another person on another device registers, links their **own** wallet, enters that code, and joins. They initially appear as **pending**.
4. The group creator clicks **Activate on Fuji** for each pending member. This signs a real `addMember()` transaction. Until that transaction is confirmed and verified by the Python backend, the new member **cannot contribute**.
5. Any active member can **contribute any positive amount of test AVAX**. No fixed instalment. Each contribution is a wallet-signed Fuji transaction. Each active member sees the group's real balance, individual totals and confirmed transaction history, with explorer links.
6. Any active member can **request a payout to another active member**. The requester automatically provides the first approval. Other members each approve using their own wallet. When the configured threshold is met, a member executes the payout. Smart contract checks prevent duplicate approvals, outsiders and repeated payouts.
7. User names and email addresses remain **off-chain** and are shown **only to group members**. Public Fuji records contain wallet addresses, group keys, values, event types and transaction hashes. Public blockchains cannot hide wallet transactions. Wallet addresses may be linkable to real identities outside this app.
8. Amounts can be typed as a **rand estimate**. CoinGecko/CryptoCompare supply a *live mainnet AVAX/ZAR reference*, if available. The actual transaction still sends only **valueless Fuji test AVAX**. It is **not** an exchange, a rand transfer, nor a real fiat payment.

A fresh database shows **no accounts, groups, balances, transactions, members or sample names**. The first registered user is genuine test data you enter. Once you create a group, you count as its first member—there are no invented members.

## Step 1 — Run on Windows in VS Code

1. Extract **StokvelVault_MultiUser** into a NEW folder. Don't merge with previous StokvelVault versions.
2. Open that folder in VS Code.
3. **Double-click `START_HERE.bat` in File Explorer**, or run `./START_HERE.bat` in VS Code's PowerShell terminal. Do NOT run `npm start` for this version.
4. The script creates `.venv`, installs Python dependencies and starts FastAPI.
5. Open **http://127.0.0.1:8000**. Keep the server terminal open.
6. Register your account and connect a **dedicated test wallet** (Core or MetaMask). The wallet verification should request a signature **but never a payment**.

If the installer fails, copy the *terminal error*, not a screenshot of the browser. Requirements: Python **3.11+**, network access on first install, a browser wallet, and, later, Node.js for contract compilation. Python 3.12 or 3.13 is appropriate.

Manual startup (VS Code PowerShell):

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
.\.venv\Scripts\python.exe -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
```

## Step 2 — Deploy the shared smart contract to Avalanche Fuji

These are **later steps** for your guided process; first get the app running.

- Get a new **disposable Fuji test wallet** and obtain free test AVAX. Keep your mainnet wallet and real funds out of this prototype. Configure Fuji: **RPC `https://api.avax-test.network/ext/bc/C/rpc`**, **Chain ID `43113`**, currency symbol `AVAX`.
- In VS Code, `cd blockchain`, then `npm.cmd install`, `npm.cmd run compile`, `npm.cmd test`.
- Copy `blockchain/.env.example` to `blockchain/.env`. In that file, set the **private key for a new TESTNET-only wallet** as `FUJI_DEPLOYER_PRIVATE_KEY`. **Never paste a real wallet key, never commit .env, never send private keys to ChatGPT**.
- Run `npm.cmd run deploy:fuji`. Deployment verifies Fuji chain 43113 and saves `blockchain/deployment-fuji.json` (with address and block number). Restart the Python server and refresh the app.
- In the app, connect your **creator wallet** via the browser wallet extension. Create a group and click **Publish on Fuji**. This signs `createGroup` with the creator wallet. `GroupCreated` receipt and contract state are verified on the server before the app labels the group live.
- Invite and activate two or more member wallets, make contributions, request payouts and approve using **separate signed-in browser sessions and wallets**.
- Verify explorer transactions at <https://testnet.snowtrace.io>.

The **deployer** wallet may be different from the creator wallet. The backend **never** needs an application signing key; users sign their own Fuji transactions.

## Local architecture

| Layer | Technology | Stores |
|---|---|---|
| Browser | Responsive HTML, CSS, JS, Ethers.js | UI; wallet provider issues signature requests |
| Python API | FastAPI + Argon2 + wallet-message verification | Accounts, sessions, invitation-only groups, memberships |
| Database | SQLite (`data/stokvel.sqlite3`) | Private off-chain metadata; **not money** |
| Avalanche Fuji | Solidity `StokvelVault` contract | Real testnet deposits, balances, votes and payouts |
| Blockchain explorer | Snowtrace Fuji | Public transaction receipts |
| Rate display | CoinGecko / CryptoCompare | Indicative AVAX/ZAR rate, or explicit unavailable state |

The frontend downloads Ethers.js from a public CDN **on first wallet connection**. Live chain reads use the Fuji RPC; transactions require a wallet extension and test AVAX for gas.

**Important multi-user hosting distinction:** `127.0.0.1` is *only your computer*. For multiple people to use their own devices, deploy the **Python backend plus persistent database** on a publicly accessible **HTTPS** domain and have all users open that same URL. `data/stokvel.sqlite3` needs persistent disk, or replace SQLite with managed PostgreSQL when hosting. A stateless deployment that deletes SQLite on restart will lose accounts and group names. Set `SV_COOKIE_SECURE=1` behind HTTPS. Add trusted hosts, email verification, password recovery and hardened abuse protections before anything beyond a controlled hackathon demo. Deploy the Solidity contract **separately**, just once.

## Safety & limitations

- Testnet-only, unaudited smart contract. **Never use with real funds.**
- Membership and threshold choices are immutable on-chain for the scope of this hackathon prototype. A production product would need treasury audits, revocation/governance, recovery, fraud controls, accessibility/security testing and real regulatory review.
- Profile names, group labels and emails are intentionally **not** written to chain. Chain is **public**, so wallet addresses and transaction values are public and can be correlated to identities.
- A valid invite code allows several joins up to its configured usage limit. Only the creator can activate a new on-chain member. The creator is initially the only active member, so payouts with threshold >= 2 require invited active members.
- Backend receipt verification depends on a responsive Fuji RPC and the correct deployed contract address. If verification fails, the UI does **not** mark a transaction as verified. The transaction might nevertheless have succeeded on Fuji: check explorer before attempting it a second time.
- Price data is *not* the value of Fuji tokens. The app displays the reference source, never a fabricated conversion rate.
- This code was tested for local Python UI/auth and empty data behavior; **complete compile/deploy and live Fuji integration require installing npm packages and test AVAX in your environment**. Don't claim full chain verification until those transactions have been executed.

## Official references

- <https://build.avax.network/docs/primary-network>
- <https://docs.avax.network/docs/rpcs/c-chain>
- <https://github.com/avalancheteam1/workshops/blob/main/workshops/hackathon-prep/en/README.md>
