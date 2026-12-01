# AevumPay — Docker image (Next.js standalone)
# Build:  docker build -t aevumpay .
# Run:    docker run -p 3000:3000 \
#           -e RELAYER_PRIVATE_KEY=0x... \
#           aevumpay
# RELAYER_PRIVATE_KEY is optional (enables POST /api/relay gasless payments);
# without it the app still serves invoices, standard payments and receipts.
# The NEXT_PUBLIC_* addresses below default to the deployed Aevum testnet
# contracts (chain 44005); override with --build-arg to point elsewhere.

FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.8.1 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages ./packages
COPY web/package.json ./web/package.json
RUN pnpm install --frozen-lockfile

FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.8.1 --activate
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/web/node_modules ./web/node_modules
COPY . .
ARG NEXT_PUBLIC_CHECKOUT_AEVUM=0x58844225805aA4C5eB0c4c8670b43cb4E69E9BcF
ARG NEXT_PUBLIC_INVOICEPAY_AEVUM=0x90498075c0FFD10Ff94558b138962310fF43F6a6
ARG NEXT_PUBLIC_NETWORKS=aevum
ENV NEXT_PUBLIC_CHECKOUT_AEVUM=$NEXT_PUBLIC_CHECKOUT_AEVUM
ENV NEXT_PUBLIC_INVOICEPAY_AEVUM=$NEXT_PUBLIC_INVOICEPAY_AEVUM
ENV NEXT_PUBLIC_NETWORKS=$NEXT_PUBLIC_NETWORKS
RUN pnpm --filter web build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs
COPY --from=builder /app/web/.next/standalone ./
COPY --from=builder /app/web/.next/static ./web/.next/static
USER nextjs
EXPOSE 3000
CMD ["node", "web/server.js"]
