FROM node:23-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY . .
ENV DATA_DIR=/data
RUN mkdir -p /data
CMD ["node", "index.js"]
