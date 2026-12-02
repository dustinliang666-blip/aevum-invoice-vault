# From the repository or bundle root:
# docker buildx build --load --build-context invoice=tracks/bounties/qday_aevum_invoice tracks/bounties/qday_aevum_deploy
FROM node:22-alpine
WORKDIR /app
ENV PORT=8788 HOST=0.0.0.0
COPY --from=invoice --chown=node:node /src ./src
COPY --from=invoice --chown=node:node /public ./public
COPY --from=invoice --chown=node:node /LICENSE ./LICENSE
USER node
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=3s --start-period=3s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8788/health').then(r => { if (!r.ok) process.exitCode = 1 }).catch(() => { process.exitCode = 1 })"]
CMD ["node", "src/server/app.mjs"]
