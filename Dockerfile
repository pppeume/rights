FROM node:20-slim

WORKDIR /app

# 의존성 먼저 설치 (better-sqlite3 빌드용 도구 포함)
COPY package*.json ./
RUN apt-get update && apt-get install -y python3 make g++ \
  && npm install --omit=dev \
  && apt-get purge -y python3 make g++ && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/*

COPY . .

# 데모 데이터 시드 후 기동 (영구 운영 시 seed 단계는 제거)
ENV PORT=3000 NODE_ENV=production
EXPOSE 3000
CMD ["sh", "-c", "npm run seed && npm start"]
