# syntax=docker/dockerfile:1

# ===== 阶段一：构建 React + TypeScript 前端 =====
FROM node:22-alpine AS frontend
WORKDIR /build
COPY frontend/package*.json ./
RUN npm install --registry=https://registry.npmmirror.com
COPY frontend/ ./
RUN npm run build:all

# ===== 阶段二：FastAPI 运行时（同时托管前端静态产物） =====
FROM python:3.12-slim AS runtime
WORKDIR /app
ENV PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    STATIC_DIR=/app/frontend/dist \
    APP_DB_PATH=/app/data/app.db

COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -i https://pypi.tuna.tsinghua.edu.cn/simple -r requirements.txt

COPY backend/ ./
COPY --from=frontend /build/dist ./frontend/dist
RUN chmod +x ./entrypoint.sh && mkdir -p /app/data

EXPOSE 8000
ENTRYPOINT ["./entrypoint.sh"]
