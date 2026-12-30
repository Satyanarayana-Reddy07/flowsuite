FROM node:20-alpine AS web
WORKDIR /web
COPY web/package.json .
RUN npm install
COPY web .
RUN npm run build

FROM node:20-alpine AS build
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json .
COPY prisma ./prisma
RUN npm install
COPY tsconfig.json .
COPY src ./src
RUN npm run build

FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json .
COPY prisma ./prisma
RUN npm install --omit=dev
COPY --from=build /app/dist ./dist
# the API serves the React app, so one Render service is enough
COPY --from=web /web/dist ./public
CMD ["node","dist/server.js"]
