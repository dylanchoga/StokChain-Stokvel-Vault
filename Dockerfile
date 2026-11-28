# Local development image. Blockchain transactions are signed in each member's browser wallet.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    SV_DATA_DIR=/app/data

WORKDIR /app

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend /app/backend
COPY frontend /app/frontend

EXPOSE 8000
CMD ["python", "-m", "uvicorn", "backend.app:APP", "--host", "0.0.0.0", "--port", "8000", "--reload", "--reload-dir", "/app/backend"]
