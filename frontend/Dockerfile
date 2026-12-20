# syntax=docker/dockerfile:1

# --- Stage 1: Build the React/Vite production bundle ---
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG VITE_API_URL=""
ENV VITE_API_URL=${VITE_API_URL}

RUN npm run build

# --- Stage 2: Serve static assets directly from Caddy ---
FROM caddy:2-alpine AS runtime

COPY --from=builder /app/dist /srv
