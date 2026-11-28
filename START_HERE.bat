@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Setting up Python virtual environment...
  py -3 -m venv .venv
  if errorlevel 1 (python -m venv .venv)
)
if not exist ".venv\Scripts\python.exe" (
  echo Python 3.11+ is required. Install Python, then retry.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m pip install -r backend\requirements.txt
if errorlevel 1 (
  echo Python package installation failed. Read the error above.
  pause
  exit /b 1
)
echo Opening Stokvel Vault on http://127.0.0.1:8000
echo Once Uvicorn reports it is running, open this address in Chrome.
echo Keep this terminal window open while using the app.
".venv\Scripts\python.exe" -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
if errorlevel 1 (
  echo Application failed to start. Please send the error above.
  pause
)
