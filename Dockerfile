FROM node:22-bookworm-slim AS frontend
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Empty selects the same-origin Python API in the combined container.
ENV NEXT_PUBLIC_API_BASE_URL=""
RUN npm run build

FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    libglib2.0-0 libgomp1 libgl1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY *.py ./
COPY model_card.json ./
COPY --from=frontend /build/out ./frontend/out
EXPOSE 7860
ENV FRONTEND_DIST=/app/frontend/out
CMD ["python", "-m", "uvicorn", "api:app", "--host", "0.0.0.0", "--port", "7860", "--workers", "1", "--no-access-log"]
