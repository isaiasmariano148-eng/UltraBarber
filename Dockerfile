FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498
WORKDIR /app
COPY server.cjs pix-emv.cjs qr-svg.cjs license-guard.cjs package.json ./
COPY public ./public
ENV HOST=0.0.0.0
ENV PORT=18790
EXPOSE 18790
CMD ["node", "server.cjs"]
