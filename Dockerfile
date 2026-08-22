### Build container ###
FROM node:22-alpine AS builder

COPY package.json package-lock.json ./
RUN npm ci

COPY src src
COPY tsconfig.json ./
RUN npx tsc

### Distributed container ###
FROM node:22-alpine

WORKDIR /moxxy

COPY --from=builder package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder dist dist

CMD ["npm", "run", "start"]