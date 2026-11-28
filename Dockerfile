# Multi-stage so compilers, devDependencies and sources stay in the build
# stages; the runtime image carries only production deps and built output,
# which keeps it small and shrinks what an attacker could find inside it.
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci

FROM deps AS build
COPY . .
RUN npm run build

FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/package.json /app/package-lock.json ./
COPY --from=deps /app/shared/package.json shared/
COPY --from=deps /app/server/package.json server/
COPY --from=deps /app/client/package.json client/
RUN npm ci --omit=dev --workspace server
COPY --from=build /app/shared/dist shared/dist
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist
USER node
EXPOSE 3000
CMD ["node", "server/dist/index.js"]
