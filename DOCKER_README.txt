STOKVEL VAULT - DOCKER ADD-ON

Copy Dockerfile, compose.yaml and .dockerignore into the existing StokvelVault_MultiUser project root (the folder containing backend, frontend and data).

Then stop the old local Python server if one is running (Ctrl+C in the terminal), start Docker Desktop, and run in VS Code's PowerShell terminal:
    docker compose up -d --build

Open http://127.0.0.1:8000

Check:
    docker compose ps
    docker compose logs --tail=50 stokvel

Stop container when desired:
    docker compose down

The Docker bind mount keeps your CURRENT data/stokvel.sqlite3 and frontend/backend files on your Windows machine: it does NOT initialize a new empty database or overwrite saved user data. The database is not put in the image. The service auto-restarts while Docker Desktop runs, unless you explicitly stop it.

During VS Code development, frontend changes are read from your local folder immediately on refresh; backend changes auto-reload. After changes to backend/requirements.txt or Dockerfile rebuild with docker compose up -d --build.

AFTER CONTRACT DEPLOYMENT (later step):
Create a file named .env in the StokvelVault_MultiUser root with a single line:
    FUJI_CONTRACT_ADDRESS=0xYOUR_ACTUAL_FUJI_CONTRACT_ADDRESS
Then run:
    docker compose up -d
Do not put private keys in the root .env; the app only needs a public contract address. The Python container verifies testnet receipts; members sign with their own browser wallets.

Local Docker setup is for development only. Not a production secure public deployment. For mobile/remote users, deploy HTTPS + persistent database (prefer PostgreSQL). Never use real funds.
