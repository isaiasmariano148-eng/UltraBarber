FROM node:22-alpine
WORKDIR /app
COPY server.cjs pix-emv.cjs qr-svg.cjs license-guard.cjs package.json ./
COPY public ./public
ENV HOST=0.0.0.0
ENV PORT=18790
EXPOSE 18790
CMD ["node", "server.cjs"]
